/**
 * The answering agent.
 *
 * Route, then do only the work the message needs:
 *
 *   router ──┬─ chat     → short reply, no search
 *            ├─ general  → unsourced answer, labelled
 *            └─ evidence → plan → search and rank → read each hadith
 *                          → look again if something is missing
 *                          → write from the accepted ones → check quotes
 *
 * The search is planned while the router is still deciding, so the evidence
 * path waits for the slower of the two rather than for both. See
 * `.claude/kb/decisions/adr-017-route-before-retrieving.md` for the routes and
 * `adr-028-plan-search-read.md` for the search.
 *
 * Bounded by construction: one router call, one plan, and at most
 * `1 + rounds` searches, each read once.
 */

import type {
  AnswerDepth,
  AnswerRoute,
  AskRequest,
  AskResponse,
  AskStreamEvent,
  Citation,
  HadithCitation,
  Sufficiency,
  TraversalStep,
} from "@ilmi/contracts";
import { IlmiError } from "../errors.ts";
import type { LlmClient, LlmRequest } from "../llm/client.ts";
import type { Effort } from "../llm/models.ts";
import { createUsageMeter, type TokenUsage } from "../llm/usage.ts";
import type { Library, RetrievedHadith } from "../retrieval/index.ts";
import { gatherEvidence } from "./evidence.ts";
import { route, type RouteDecision, type Turn } from "./router.ts";
import { planSearch } from "./search-plan.ts";
import { createLiveQueue, createTrail, type StepHandle, type Trail } from "./trail.ts";
import {
  CHAT_RULES,
  DEPTH_INSTRUCTIONS,
  GENERAL_RULES,
  GROUNDING_RULES,
  type Agent,
} from "./types.ts";

export interface AgentDeps {
  llm: LlmClient;
  library: Library;
  /** Extra rounds of search a detailed answer may take. Default 2. */
  detailedRounds?: number;
  /** Earlier turns of the conversation, oldest first. Without it every
   *  question is answered alone. */
  history?: (conversationId: string) => Promise<Turn[]>;
  /** A sentence or two on what Ilmi holds, for "what can you do?". Live,
   *  because a stale count is a claim about evidence that is no longer true. */
  describeLibrary?: () => Promise<string>;
}

export type { Turn } from "./router.ts";

export class UngroundedAnswerError extends IlmiError {
  readonly code = "ungrounded_answer";
}

/**
 * What each depth may spend.
 *
 * `evidence` is how many narrations reach the writer: ten in three languages
 * is already several thousand tokens, and padding with weak matches dilutes
 * the strong ones. `maxTokens` replaced a flat 16,000 — see
 * `JOB_CONFIG.generation` for the 402 that forced it. Concise asks for
 * no reasoning: over five narrations it adds little and is most of the wait.
 * GLM 5.4 cannot stop, so it gets low effort (`REASONING_MANDATORY`).
 */
export const DEPTH_BUDGET: Record<AnswerDepth, { evidence: number; maxTokens: number; effort: Effort | null }> = {
  concise: { evidence: 5, maxTokens: 1_500, effort: null },
  detailed: { evidence: 10, maxTokens: 6_000, effort: "medium" },
};

/** Second looks: always one for a concise answer that came up short. */
const CONCISE_ROUNDS = 1;
const DEFAULT_DETAILED_ROUNDS = 2;

/** Turns of history the writer sees. The router reads its own window. */
const WRITER_HISTORY_TURNS = 4;
const WRITER_TURN_CHARS = 1_200;

/** Everything the writer needs, decided before a token is generated. */
interface Plan {
  route: AnswerRoute;
  depth: AnswerDepth;
  citations: Citation[];
  traversal: TraversalStep[];
  sufficiency: Sufficiency;
  allowedIds: ReadonlySet<string>;
  /** Every source text, normalised, for checking quotations. Empty when
   *  nothing was cited, which also switches the check off. */
  sourceText: string;
  llmRequest: LlmRequest;
  /** How many narrations the writer was given, for the trail. */
  sourceCount: number;
}

type Meter = { record: (u: TokenUsage) => void };

export function createAgent(deps: AgentDeps): Agent {
  /**
   * Route, gather and build the writing request.
   *
   * Shared by both entrypoints so the streaming and non-streaming answers
   * cannot diverge — two code paths to the same answer is how two versions of
   * the truth get built by accident.
   */
  async function plan(
    request: AskRequest,
    conversationId: string,
    meter: Meter,
    trail: Trail,
  ): Promise<Plan> {
    const history = deps.history ? await deps.history(conversationId).catch(() => []) : [];

    // Started before the router answers and used only if it says `evidence`. A
    // plan costs a small fraction of a cent; waiting for the router first
    // would add its whole time to every sourced answer.
    let planModel: string | undefined;
    const planning = planSearch(deps.llm, request.question, request.language, history, meter, (m) => {
      planModel = m;
    });

    const routing = trail.start(
      "route",
      "Reading your question",
      history.length > 0 ? [`Reading it with the last ${Math.min(history.length, 4)} messages of this conversation`] : [],
    );
    const decision = await route(deps.llm, request.question, history, meter, (m) => routing.model(m));
    const depth = decision.depth ?? request.depth;
    const budget = DEPTH_BUDGET[depth];
    routing.done(routeTitle(decision), [
      decision.reason,
      decision.standalone.trim() !== request.question.trim() ? `Understood as: “${decision.standalone}”` : "",
      decision.depth && decision.depth !== request.depth ? `The message asks for a ${decision.depth} answer` : "",
    ]);

    if (decision.route === "chat") {
      const library = deps.describeLibrary ? await deps.describeLibrary().catch(() => "") : "";
      return {
        ...unsourced("chat", depth),
        llmRequest: {
          job: "quick",
          system: CHAT_RULES,
          messages: [{
            role: "user",
            content: [
              library ? `What Ilmi holds right now: ${library}` : "",
              historyBlock(history),
              `Reply in language: ${request.language}`,
              `Message: ${request.question}`,
            ].filter(Boolean).join("\n\n"),
          }],
          onUsage: meter.record,
        },
      };
    }

    if (decision.route === "general") {
      return {
        ...unsourced("general", depth),
        llmRequest: {
          job: "generation",
          system: GENERAL_RULES,
          messages: [{
            role: "user",
            content: [
              historyBlock(history),
              DEPTH_INSTRUCTIONS[depth],
              `Question (${request.language}): ${decision.standalone}`,
            ].filter(Boolean).join("\n\n"),
          }],
          effort: budget.effort,
          maxTokens: budget.maxTokens,
          onUsage: meter.record,
        },
      };
    }

    // Opened now although the plan began with the router, so its time here is
    // only what the reader still had to wait.
    const thinking = trail.start("route", "Working out what to look for");
    const searchPlan = await planning;
    if (planModel) thinking.model(planModel);
    if (searchPlan) thinking.done("Worked out what to look for", [searchPlan.lookingFor]);
    else thinking.fail("Could not plan the search, so searching with your own words");

    const { hadiths, traversal, sufficiency } = await gatherEvidence(
      { llm: deps.llm, library: deps.library, meter, trail },
      {
        question: decision.standalone,
        language: request.language,
        depth,
        plan: searchPlan,
        limit: budget.evidence,
        maxRounds: depth === "concise" ? CONCISE_ROUNDS : (deps.detailedRounds ?? DEFAULT_DETAILED_ROUNDS),
      },
    );
    const sources = renderSources(hadiths);

    if (sufficiency === "none") {
      // Retrieved narrations that do not address the question are not shown:
      // a card beside "nothing in the sources covers this" reads as evidence.
      return {
        route: "evidence",
        depth,
        citations: [],
        traversal,
        sufficiency,
        allowedIds: new Set(),
        sourceText: "",
        sourceCount: 0,
        llmRequest: {
          job: "quick",
          system: GROUNDING_RULES,
          messages: [{ role: "user", content: noEvidenceMessage(request) }],
          onUsage: meter.record,
        },
      };
    }

    return {
      route: "evidence",
      depth,
      citations: hadiths.map(toCitation),
      traversal,
      sufficiency,
      // Numbered from 1 so the markers in the prose line up with the
      // references a reader sees beside it.
      allowedIds: new Set(hadiths.map((h) => String(h.hadithId))),
      sourceText: normaliseForQuote(
        hadiths.flatMap((h) => [h.text.ar, h.text.en, h.text.ur, h.isnadText]).filter(Boolean).join(" \n "),
      ),
      sourceCount: hadiths.length,
      llmRequest: {
        job: "generation",
        system: GROUNDING_RULES,
        messages: [{
          role: "user",
          content: [
            historyBlock(history),
            `Question (${request.language}): ${decision.standalone}`,
            `Answer mode: ${request.mode}`,
            DEPTH_INSTRUCTIONS[depth],
            sufficiency === "partial"
              ? "The sources only partly address this. Say what they do cover and what they leave open."
              : "",
            "SOURCES — these are the only texts you may use:",
            sources,
          ].filter(Boolean).join("\n\n"),
        }],
        effort: budget.effort,
        maxTokens: budget.maxTokens,
        onUsage: meter.record,
      },
    };
  }

  /**
   * Rewrite once on the writer's fallback model if the answer quotes anything
   * the sources do not contain, or has a word in it from another language.
   *
   * The quote check exists for a specific failure: smoothing a verified
   * translation inside quotation marks, which reads as the hadith saying
   * something it does not. The citation validator cannot see it — the [n] is
   * real, the words are not. The word check exists because 3 of GLM 5.4's 7
   * Urdu and Arabic answers on 2026-12-26 had one stray token in them
   * (`strayWords`, adr-030).
   *
   * The rewrite replaces the answer only if it quotes better, or quotes as well
   * with fewer stray words. It was once kept whatever it said, and a rewrite
   * with nine bad quotes and the model's own notes in it replaced an answer
   * with two (adr-029). If neither is clean the reader is told, because
   * refusing would leave them with nothing.
   */
  async function verifyAnswer(p: Plan, question: string, prose: string, trail: Trail): Promise<string> {
    const faultsIn = (text: string): Faults => ({
      quotes: p.sourceText ? unverifiedQuotes(text, p.sourceText) : [],
      words: strayWords(text, question, p.sourceText),
    });
    const found = faultsIn(prose);
    const clean = found.quotes.length + found.words.length === 0;
    // Nothing was quoted from a source, so a step is only worth showing if
    // there is something to fix.
    if (!p.sourceText && clean) return prose;

    const checking = trail.start("check", p.sourceText ? "Double-checking the quotes" : "Double-checking the wording");
    if (clean) {
      const quoted = quotations(prose).length;
      checking.done(
        quoted === 0
          ? "No quotes to check"
          : quoted === 1
            ? "The quote matches the hadith word for word"
            : "Every quote matches the hadith word for word",
        markerNote(prose, p.allowedIds),
      );
      return prose;
    }

    console.warn(JSON.stringify({ level: "warn", message: "answer misquotes or has stray words; rewriting", quotes: found.quotes.slice(0, 3), words: found.words.slice(0, 5) }));
    const rewritten = await deps.llm
      .complete({
        ...p.llmRequest,
        messages: [...p.llmRequest.messages, { role: "user", content: repairMessage(found) }],
        useFallback: true,
        // The answer is already worked out; this only corrects its wording. At
        // the detailed answer's medium effort DeepSeek V4 Pro thought for about
        // a minute, and two answers in 19 took 79 and 98 seconds
        // (eval/reports/2026-12-26-urdu-arabic.md).
        effort: null,
        onModel: (m) => checking.model(m),
      })
      // A failed repair is no reason to lose the answer it was repairing.
      .catch(() => null);
    const after = rewritten === null ? found : faultsIn(rewritten);
    const better =
      rewritten !== null &&
      // The backup once answered an Arabic question in English, which quotes
      // soundly and is still the wrong answer to put in its place.
      mostlyArabic(rewritten) === mostlyArabic(prose) &&
      rewritten.trim() !== "" &&
      (after.quotes.length < found.quotes.length ||
        (after.quotes.length === found.quotes.length && after.words.length < found.words.length));
    const kept = better ? rewritten : prose;
    const left = better ? after : found;
    if (left.quotes.length + left.words.length > 0) {
      console.warn(JSON.stringify({ level: "warn", message: "answer still has faults after the rewrite", kept: better ? "rewrite" : "original", quotes: left.quotes.slice(0, 3), words: left.words.slice(0, 5) }));
    }
    // Said to the reader, not only logged: a quote that may be wrong is the one
    // outcome where they should trust the reference over the prose.
    checking.done(checkedTitle(found, left), [
      ...(left.quotes.length > 0 ? left : found).quotes.map((q) => `Not in the sources: “${q}”`),
      ...(left.words.length > 0 ? left : found).words.map((w) => `Out of place: “${w}”`),
      ...markerNote(kept, p.allowedIds),
    ]);
    return kept;
  }

  /** Open the writing step and return the request with the model reported to it. */
  function startWriting(p: Plan, trail: Trail): { step: StepHandle; request: LlmRequest } {
    const step = trail.start("write", writeTitle(p));
    return { step, request: { ...p.llmRequest, onModel: (m) => step.model(m) } };
  }

  function respond(
    request: AskRequest,
    conversationId: string,
    p: Plan,
    prose: string,
    usage: TokenUsage,
    trail: Trail,
  ): AskResponse {
    return {
      conversationId,
      answer: validateCitations(prose.trim(), p.allowedIds),
      language: request.language,
      mode: request.mode,
      depth: p.depth,
      route: p.route,
      grounded: p.route === "evidence" && p.citations.length > 0,
      citations: p.citations,
      traversal: p.traversal,
      sufficiency: p.sufficiency,
      disclaimer: "context-not-fatwa",
      usage,
      trail: trail.steps(),
    };
  }

  return {
    async answer(request, conversationId): Promise<AskResponse> {
      // One meter for the whole answer: routing, judging and planning are
      // model calls too, and a limit that counted only what the reader can
      // see would undercount every question.
      const meter = createUsageMeter();
      // Recorded here too, though nothing streams: the trail is stored with
      // the answer, and a channel that cannot stream can still show it after.
      const trail = createTrail(() => {});
      const p = await plan(request, conversationId, meter, trail);
      const writing = startWriting(p, trail);
      let prose: string;
      try {
        prose = await deps.llm.complete(writing.request);
      } catch (error) {
        writing.step.fail("Could not finish writing the answer");
        throw error;
      }
      writing.step.done(wroteTitle(p));
      const checked = await verifyAnswer(p, request.question, prose, trail);
      return respond(request, conversationId, p, checked, meter.total, trail);
    },

    async *answerStream(request, conversationId): AsyncIterable<AskStreamEvent> {
      const meter = createUsageMeter();
      // Every step is sent as it starts and as it finishes, while the work is
      // still happening. A `status` line rides along for clients that predate
      // `step`. See adr-020.
      const live = createLiveQueue<AskStreamEvent>();
      const trail = createTrail((step) => {
        if (step.state === "running" && step.model === undefined) live.push({ type: "status", stage: step.title });
        live.push({ type: "step", step });
      });

      const planning = plan(request, conversationId, meter, trail);
      yield* live.until(planning);
      const p = await planning;

      // Citations before prose, so source cards render while the answer is
      // still arriving rather than making a reader wait to discover what it
      // was based on. Empty for an unsourced route, which is itself the signal.
      yield { type: "citations", citations: p.citations };

      const writing = startWriting(p, trail);
      yield* live.flush();
      let prose = "";
      try {
        for await (const delta of deps.llm.stream(writing.request)) {
          prose += delta;
          // The model id is reported when the stream opens, so the writing
          // step names its model before the first words land.
          yield* live.flush();
          yield { type: "delta", text: delta };
        }
      } catch (error) {
        writing.step.fail("Could not finish writing the answer");
        yield* live.flush();
        throw error;
      }
      writing.step.done(wroteTitle(p));
      yield* live.flush();

      // Validated AFTER streaming, which is the honest trade: a reader may
      // briefly see a marker that gets corrected in the final response. The
      // alternative is buffering the whole answer and losing streaming
      // entirely, and an unknown marker renders as inert text rather than a
      // false citation — the prose around it is still grounded. Usage is read
      // after the stream has drained: adapters report it on the last frame.
      // A failed quotation check replaces the streamed prose in `done`; every
      // client renders the final response over what was streamed.
      const checking = verifyAnswer(p, request.question, prose, trail);
      yield* live.until(checking);
      const checked = await checking;
      yield { type: "done", response: respond(request, conversationId, p, checked, meter.total, trail) };
    },
  };
}

/** The parts of a plan that are the same for every unsourced route. */
function unsourced(routeName: "chat" | "general", depth: AnswerDepth) {
  return {
    route: routeName,
    depth,
    citations: [] as Citation[],
    traversal: [] as TraversalStep[],
    // `none` because no verified evidence was used — which is true, and is
    // what keeps the field from ever reading as a confidence signal on an
    // answer that cites nothing. Channels render the route, not this.
    sufficiency: "none" as const,
    allowedIds: new Set<string>(),
    sourceText: "",
    sourceCount: 0,
  };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Trail wording
 *
 * Every title below is chosen by an outcome the code just observed. None is
 * shown unless the step it describes ran. See adr-020.
 *
 * Written for someone who asked a question, not for someone who knows how this
 * is built: no "evidence", "narrations", "sources" or "judge", and no count
 * that only means something to us. See adr-025.
 * ────────────────────────────────────────────────────────────────────────── */

function routeTitle(d: RouteDecision): string {
  if (d.fellBack) return "Not sure what kind of question this is, so checking the hadith";
  switch (d.route) {
    case "chat":
      return "No need to search for this one";
    case "general":
      return "A general question, so this answer is not from hadith";
    case "evidence":
      return "This one needs an answer from hadith";
  }
}

function writeTitle(p: Plan): string {
  if (p.route === "evidence" && p.sourceCount === 0) return "Our library does not cover this, so saying so";
  return p.route === "chat" ? "Writing a reply" : "Writing your answer";
}

function wroteTitle(p: Plan): string {
  return p.route === "chat" ? "Reply written" : "Answer written";
}

/** Citation markers the validator will strip, said out loud. */
function markerNote(prose: string, allowed: ReadonlySet<string>): string[] {
  const stray = [...prose.matchAll(/\[(\d+)\]/g)].filter((m) => {
    const n = Number(m[1]);
    return n < 1 || n > allowed.size;
  }).length;
  return stray > 0
    ? [`Removed ${stray} reference marker${stray === 1 ? "" : "s"} that pointed at no source`]
    : [];
}

function noEvidenceMessage(request: AskRequest): string {
  // Reached when narrations WERE retrieved but none addresses the question,
  // as well as when nothing was retrieved at all. Both are the same
  // instruction: do not improvise over evidence that does not fit. It is
  // told that explicitly rather than handed an empty source block and left to
  // improvise — which is precisely when a model invents.
  return [
    `Question (${request.language}): ${request.question}`,
    "",
    "NO VERIFIED SOURCES were found for this question in the corpus.",
    "Say so plainly, in two or three sentences, in the language asked. Do not",
    "answer from your own knowledge, do not cite anything, and do not speculate",
    "about what the answer might be. Suggest rephrasing with the specific topic,",
    "or asking a qualified scholar.",
  ].join("\n");
}

/** What was wrong with a finished answer: misquotes, and words from another language. */
interface Faults {
  quotes: string[];
  words: string[];
}

function checkedTitle(found: Faults, left: Faults): string {
  if (left.quotes.length > 0) return "A quote may not match exactly, so please read the hadith itself";
  if (left.words.length > 0) return "A word in this answer may be out of place";
  if (found.quotes.length === 0) return "Fixed a word that was out of place";
  return found.quotes.length === 1
    ? "Fixed a quote so it matches the hadith exactly"
    : `Fixed ${found.quotes.length} quotes so they match the hadith exactly`;
}

/** Sent after the original request when the answer to it had faults. */
function repairMessage({ quotes, words }: Faults): string {
  return [
    ...(quotes.length > 0
      ? [
          "An earlier draft put these words in quotation marks, and they are not in the SOURCES:",
          ...quotes.slice(0, 5).map((q) => `- ${q.slice(0, 200)}`),
          "Put words in quotation marks only when they are copied exactly from one source.",
          "Otherwise say it in your own words with no quotation marks.",
        ]
      : []),
    ...(words.length > 0
      ? [
          "An earlier draft had these stray words from another language in it:",
          ...words.slice(0, 5).map((w) => `- ${w.slice(0, 60)}`),
          "Write every word in the language of the answer.",
        ]
      : []),
    "Write the answer again in the same language, following every rule above. Write only the",
    "answer, with nothing about this correction.",
  ].join("\n");
}

function historyBlock(history: readonly Turn[]): string {
  const recent = history.slice(-WRITER_HISTORY_TURNS);
  if (recent.length === 0) return "";
  // Labelled as context so an earlier answer is never treated as a source:
  // only the SOURCES block below may be cited.
  return [
    "Earlier in this conversation (context only — not a source, do not cite it):",
    ...recent.map((t) => `${t.role}: ${t.content.length > WRITER_TURN_CHARS ? `${t.content.slice(0, WRITER_TURN_CHARS)}…` : t.content}`),
  ].join("\n");
}

/**
 * Fold text to a comparison key: no diacritics or tatweel, no punctuation,
 * one space. A throwaway key for matching, never shown.
 */
export function normaliseForQuote(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/\u0640/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Quotations shorter than this are phrases, not quotations of a text. */
const MIN_QUOTE_WORDS = 4;

/**
 * Quoted passages in `prose` that do not appear in the sources.
 *
 * Reads “…”, ”…“, «…» and "…". A quotation with an ellipsis is checked piece by
 * piece, since eliding is legitimate and paraphrasing is not. Exported for
 * tests.
 */
export function unverifiedQuotes(prose: string, normalisedSources: string): string[] {
  const bad: string[] = [];
  for (const quote of quotations(prose)) {
    for (const piece of quote.split(/\.\.\.|…/)) {
      const key = normaliseForQuote(piece);
      if (key.split(" ").filter(Boolean).length < MIN_QUOTE_WORDS) continue;
      if (!normalisedSources.includes(key)) {
        bad.push(piece.trim());
        break;
      }
    }
  }
  return bad;
}

/** Whether a text is written mainly in Arabic script, as Urdu and Arabic are. */
function mostlyArabic(text: string): boolean {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  const arabic = text.match(/\p{Script=Arabic}/gu)?.length ?? 0;
  return arabic > letters / 2;
}

/**
 * Words in `prose` that belong to another language, such as "предостав" or
 * "رperPage" in the middle of an Urdu sentence.
 *
 * A wrong token now and then, not a wrong meaning, but in an answer about
 * hadith it costs the reader's trust in the rest. What counts:
 *
 * - in an answer written mostly in Arabic script: a word joining Arabic and
 *   Latin letters, an accented Latin word, or a word in any third script;
 * - in a sourced answer, also a lower-case Latin word in Arabic-script prose,
 *   and a third script in any answer. An unsourced one may have good reason,
 *   such as an English email somebody asked for in Urdu.
 *
 * Words from the question or the sources are never stray, nor are capitalised
 * Latin names. Exported for tests.
 */
export function strayWords(prose: string, question: string, normalisedSources: string): string[] {
  const arabicScript = mostlyArabic(prose);
  const sourced = normalisedSources !== "";
  if (!arabicScript && !sourced) return [];
  const known = new Set(`${normaliseForQuote(question)} ${normalisedSources}`.split(" "));

  // Split on everything but letters, marks and joiners, so "[1]" and
  // punctuation never glue two words together.
  const words = prose.match(/[\p{L}\p{M}\u200c\u200d]+/gu) ?? [];
  const stray = words.filter((word) => {
    if (known.has(normaliseForQuote(word))) return false;
    if (/[^\p{Script=Arabic}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(word)) return true;
    if (!arabicScript || !/\p{Script=Latin}/u.test(word)) return false;
    if (/\p{Script=Arabic}/u.test(word)) return true;
    return /[^\x00-\x7f]/.test(word) || (sourced && /^[a-z]{2,}/.test(word));
  });
  return [...new Set(stray)];
}

/** Quoted passages long enough to be a quotation of a text rather than a phrase. */
export function quotations(prose: string): string[] {
  // Urdu opens with ” and closes with “. Read as “…”, that captured the prose
  // BETWEEN two quotations and sent sound Urdu answers to be rewritten. So a
  // curly mark opens or closes by its turn, starting again at each paragraph.
  const curly = prose.split(/\n\s*\n/).flatMap((para) => [...para.matchAll(/[“”]([^“”]+)[“”]/g)].map((m) => m[1]!));
  const others = [...prose.matchAll(/«([^»]+)»|"([^"\n]+)"/g)].map((m) => m[1] ?? m[2] ?? "");
  return [...curly, ...others]
    .filter((q) => q.split(/\.\.\.|…/).some((piece) => normaliseForQuote(piece).split(" ").filter(Boolean).length >= MIN_QUOTE_WORDS));
}

/* ────────────────────────────────────────────────────────────────────────────
 * Grounding
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Strip any citation marker pointing at something not retrieved.
 *
 * The cheapest and highest-value guard in the system. Published evaluations of
 * general models on Islamic questions report citations to works that do not
 * exist or do not say what is claimed — and a reader checks a citation far
 * less often than they trust one.
 *
 * Stripped rather than rejected outright. A marker is a reference into a list
 * the reader can see; a marker for source 7 when five were retrieved is a
 * numbering slip, not a fabricated hadith, and discarding an otherwise
 * grounded answer over it serves nobody. A fabricated *narration* cannot
 * appear this way — the model only ever sees the retrieved texts.
 */
export function validateCitations(prose: string, allowedIds: ReadonlySet<string>): string {
  const count = allowedIds.size;

  return prose.replace(/\[(\d+)\]/g, (marker, digits: string) => {
    const index = Number(digits);
    return index >= 1 && index <= count ? marker : "";
  });
}

/**
 * Render the evidence for the prompt.
 *
 * Numbered from 1, matching the markers the model is asked to use and the
 * cards the reader sees.
 *
 * The grading caveat is included per source and not as a blanket note at the
 * top: it belongs to the narration, and a model given it once at the top tends
 * to state it once and then write as though it did not apply.
 */
function renderSources(hadiths: readonly RetrievedHadith[]): string {
  return hadiths
    .map((h, i) => {
      const lines = [`[${i + 1}] ${h.reference} — ${h.collection}`];

      // The grade is only stated when somebody assessed it. Upstream's column
      // defaults to `sahih`, so printing it bare would assert the strongest
      // word in the vocabulary about evidence nobody graded.
      lines.push(
        `    grading: ${h.grade} (not independently assessed — do not present this as a scholarly finding)`,
      );

      for (const [lang, label] of [["ar", "Arabic"], ["en", "English"], ["ur", "Urdu"]] as const) {
        const text = h.text[lang];
        if (text) lines.push(`    ${label}: ${text}`);
      }
      return lines.join("\n");
    })
    .join("\n\n");
}

function toCitation(h: RetrievedHadith): Citation {
  const citation: HadithCitation = {
    kind: "hadith",
    rung: "transmitted",
    sourceSystem: "hadith-translation",
    hadithId: h.hadithId,
    reference: h.reference as HadithCitation["reference"],
    collection: h.collection,
    grade: h.grade,
    // Pessimistic, and correct for the corpus as it stands: upstream's grade
    // column is an importer default on effectively every row. When real
    // gradings are sourced this comes from the node.
    gradeAssessed: false,
    verification: "ai_checked",
    text: h.text,
    ...(h.isnadText ? { isnadText: h.isnadText } : {}),
    usedFor: describeMatch(h),
  };
  return citation;
}

/** Why this narration is in the set, in words a reader can check. */
function describeMatch(h: RetrievedHadith): string {
  if (h.via.kind === "traversal") return `reached from ${h.via.from} via ${h.via.edge}`;
  switch (h.via.matched) {
    case "reference":
      return "asked for by its reference";
    case "words":
      return "contains the words searched for";
    case "question":
      return "matched a question this narration answers";
    case "scenario":
      return "matched a situation this narration speaks to";
    case "summary":
      return "matched the subject of this narration";
    case "matn":
      return "matched the wording of the narration itself";
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * What this does not do
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Stated so nobody reads this as finished:
 *
 * - **Hadith only.** The router can tell a Qur'an question from a hadith one,
 *   but the library searches only hadith, so both go to the same
 *   search. When verses and tafsir are searchable, a model choosing among
 *   search tools starts to earn its cost over a fixed route — see adr-017.
 * - **The router is unmeasured.** Its tests check parsing and fallbacks, not
 *   how often it routes a real question correctly. The gold set (B1) should
 *   carry a route label per question.
 * - **History is a window, not memory.** The last few turns, clipped.
 */
