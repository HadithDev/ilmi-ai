/**
 * The answering agent.
 *
 * Route, then do only the work the message needs:
 *
 *   router ─────────┬─ chat     → short reply, no search
 *                    ├─ general  → unsourced answer, labelled
 *                    └─ evidence → search 1–3 phrasings at once
 *                                  → (detailed) look again + traverse
 *                                  → judge → write → validate citations
 *
 * The raw question is searched while the router is still deciding, so the
 * evidence path pays for the router only in the time it takes, not on top of
 * the search. See `.claude/kb/decisions/adr-017-route-before-retrieving.md`.
 *
 * Bounded by construction: one router call, at most one search round of
 * phrasings in parallel, and in detailed depth the expander's capped rounds.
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
import type {
  EvidenceExpander,
  RetrievalResult,
  Retriever,
  RetrievedHadith,
} from "../retrieval/index.ts";
import { route, type RouteDecision, type Turn } from "./router.ts";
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
  /** Single-shot search. Each phrasing the router writes is one call. */
  retriever: Retriever;
  /** Gap-driven extra rounds and traversal, for detailed answers. Without
   *  it, a detailed answer reads more narrations but searches once. */
  expander?: EvidenceExpander;
  /** Earlier turns of the conversation, oldest first. Without it every
   *  question is answered alone. */
  history?: (conversationId: string) => Promise<Turn[]>;
  /** A sentence or two on what Ilmi holds, for "what can you do?". Live,
   *  because a stale count is a claim about evidence that is no longer true. */
  library?: () => Promise<string>;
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

    // Speculative: started before the router answers, used only if it says
    // `evidence`. An embedding and a vector query cost far less than making
    // every sourced answer wait for the router first.
    const speculative = settle(
      deps.retriever.retrieve({
        question: request.question,
        language: request.language,
        limit: DEPTH_BUDGET[request.depth].evidence,
      }),
    );

    const routing = trail.start(
      "route",
      "Reading the question",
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
      const library = deps.library ? await deps.library().catch(() => "") : "";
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

    const gathered = await gather(request, decision, depth, speculative, meter, trail);
    let { hadiths, traversal } = gathered;
    let sources = renderSources(hadiths);
    let sufficiency = await judgeStep(trail, deps.llm, decision.standalone, hadiths, sources, meter);

    // A concise answer the judge calls partial gets one more look before it
    // settles for "the sources only partly cover this": one planned search,
    // no traversal, then judged again. Detailed answers have already done
    // this in `gather`. Kept to partial — on `none` the first search found
    // nothing relevant at all, and a reworded search of the same corpus
    // rarely changes that, while it always costs a planner call.
    if (sufficiency === "partial" && depth === "concise" && deps.expander) {
      const looking = trail.start("expand", "Looking again for what the first search missed");
      const second = await deps.expander.expand(
        { question: decision.standalone, language: request.language, limit: budget.evidence },
        hadiths,
        gathered.tried,
        meter.record,
        { maxRounds: 1, traverse: false },
      );
      const before = new Set(hadiths.map((h) => h.hadithId));
      closeExpandStep(looking, hadiths, second.hadiths, second.steps);
      if (second.hadiths.some((h) => !before.has(h.hadithId))) {
        hadiths = second.hadiths;
        traversal = [...traversal, ...second.steps];
        sources = renderSources(hadiths);
        sufficiency = await judgeStep(trail, deps.llm, decision.standalone, hadiths, sources, meter);
      }
    }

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
   * Search every phrasing at once and merge.
   *
   * Merged round-robin rather than by score: scores are not comparable
   * across queries (`RetrievedHadith.score`), so sorting would let whichever
   * phrasing happens to score high crowd out the rest. Round-robin gives each
   * phrasing its best hits first, with the raw question leading.
   */
  async function gather(
    request: AskRequest,
    decision: RouteDecision,
    depth: AnswerDepth,
    speculative: Promise<Settled<RetrievalResult>>,
    meter: Meter,
    trail: Trail,
  ): Promise<{ hadiths: RetrievedHadith[]; traversal: TraversalStep[]; tried: string[] }> {
    const limit = DEPTH_BUDGET[depth].evidence;
    const seen = new Set([request.question.trim().toLowerCase()]);
    const phrasings: string[] = [];
    // A follow-up's standalone form leads, because the raw "and for women?"
    // retrieves nothing useful on its own.
    for (const q of [decision.standalone, ...decision.queries]) {
      const key = q.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      phrasings.push(q);
    }

    const searched = [request.question, ...phrasings];
    const searching = trail.start(
      "search",
      searched.length === 1 ? "Searching the library" : `Searching the library ${searched.length} ways at once`,
      searched.map((q) => `“${q}”`),
    );

    const results = await Promise.all([
      speculative,
      ...phrasings.map((question) =>
        settle(deps.retriever.retrieve({ question, language: request.language, limit })),
      ),
    ]);

    const lists = results.filter((r): r is { ok: true; value: RetrievalResult } => r.ok).map((r) => r.value.hadiths);
    if (lists.length === 0) {
      // Every search failed — an outage, not an empty corpus. Rethrown so it
      // surfaces as an error rather than as "no evidence", which would tell
      // the reader the sources are silent when they were never read.
      const failure = results.find((r): r is { ok: false; error: unknown } => !r.ok);
      searching.fail("The library could not be searched");
      throw failure?.error ?? new Error("retrieval failed");
    }

    let hadiths = interleave(lists).slice(0, limit);
    const failed = results.length - lists.length;
    searching.done(
      hadiths.length === 0
        ? "No narrations matched"
        : `Found ${hadiths.length} narration${hadiths.length === 1 ? "" : "s"}`,
      [
        ...searched.map((q) => `Searched for “${q}”`),
        failed > 0 ? `${failed} of ${results.length} searches failed; answered from the rest` : "",
        ...hadiths.map(describeHit),
      ],
    );
    let traversal: TraversalStep[] = phrasings.map((q) => ({
      from: request.question,
      edge: `search:${q}`,
      to: "phrasing",
      status: "verified" as const,
    }));

    if (depth === "detailed" && deps.expander) {
      const looking = trail.start("expand", "Looking for what the first search missed, and following related narrations");
      const expanded = await deps.expander.expand(
        { question: decision.standalone, language: request.language, limit },
        hadiths,
        [request.question, ...phrasings],
        meter.record,
      );
      closeExpandStep(looking, hadiths, expanded.hadiths, expanded.steps);
      hadiths = expanded.hadiths;
      traversal = [...traversal, ...expanded.steps];
    }

    return { hadiths, traversal, tried: [request.question, ...phrasings] };
  }

  /**
   * Rewrite once on the writer's fallback model if the answer quotes anything
   * the sources do not contain.
   *
   * The writer is an open model by default (adr-018), and the failure that
   * makes that risky is specific: smoothing a verified translation inside
   * quotation marks, which reads as the hadith saying something it does not.
   * The citation validator cannot see it — the [n] is real, the words are
   * not. So quotations are checked against the source text and an answer
   * that fails is written again by the model that has been holding this rule.
   * If the rewrite also fails, it is kept and logged: it is still grounded
   * apart from the wording, and refusing would leave the reader with nothing.
   */
  async function verifyQuotes(p: Plan, prose: string, trail: Trail): Promise<string> {
    if (!p.sourceText) return prose;
    const checking = trail.start("check", "Checking every quotation against the narrations");
    const quoted = quotations(prose).length;
    const bad = unverifiedQuotes(prose, p.sourceText);
    if (bad.length === 0) {
      checking.done(
        quoted === 0
          ? "No direct quotations to check"
          : quoted === 1
            ? "The quotation matches the narrations word for word"
            : `All ${quoted} quotations match the narrations word for word`,
        markerNote(prose, p.allowedIds),
      );
      return prose;
    }

    console.warn(JSON.stringify({ level: "warn", message: "answer quoted text not in its sources; rewriting", quotes: bad.slice(0, 3) }));
    const rewritten = await deps.llm.complete({
      ...p.llmRequest,
      useFallback: true,
      onModel: (m) => checking.model(m),
    });
    const still = unverifiedQuotes(rewritten, p.sourceText);
    const found = `${bad.length} of ${quoted} quotation${quoted === 1 ? "" : "s"} did not match the narrations`;
    if (still.length > 0) {
      console.warn(JSON.stringify({ level: "warn", message: "rewrite still quotes text not in its sources", quotes: still.slice(0, 3) }));
      checking.done(`${found}; rewrote the answer, and the rewrite still differs in places`, [
        ...bad.map((q) => `Not in the sources: “${q}”`),
        ...markerNote(rewritten, p.allowedIds),
      ]);
    } else {
      checking.done(`${found}; rewrote the answer and it now quotes them exactly`, [
        ...bad.map((q) => `Not in the sources: “${q}”`),
        ...markerNote(rewritten, p.allowedIds),
      ]);
    }
    return rewritten;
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
        writing.step.fail("Writing the answer failed");
        throw error;
      }
      writing.step.done(wroteTitle(prose));
      const checked = await verifyQuotes(p, prose, trail);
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
        writing.step.fail("Writing the answer failed");
        yield* live.flush();
        throw error;
      }
      writing.step.done(wroteTitle(prose));
      yield* live.flush();

      // Validated AFTER streaming, which is the honest trade: a reader may
      // briefly see a marker that gets corrected in the final response. The
      // alternative is buffering the whole answer and losing streaming
      // entirely, and an unknown marker renders as inert text rather than a
      // false citation — the prose around it is still grounded. Usage is read
      // after the stream has drained: adapters report it on the last frame.
      // A failed quotation check replaces the streamed prose in `done`; every
      // client renders the final response over what was streamed.
      const checking = verifyQuotes(p, prose, trail);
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
 * ────────────────────────────────────────────────────────────────────────── */

function routeTitle(d: RouteDecision): string {
  if (d.fellBack) return "Could not classify the message, so treating it as a question for the sources";
  switch (d.route) {
    case "chat":
      return "Small talk or a question about Ilmi, so no search is needed";
    case "general":
      return "Needs no religious evidence, so answering from general knowledge, labelled as such";
    case "evidence":
      return "Needs evidence from the verified library";
  }
}

function writeTitle(p: Plan): string {
  if (p.route === "chat") return "Replying";
  if (p.route === "general") return `Writing a ${p.depth} general answer`;
  if (p.sourceCount === 0) return "Writing a short note that the library does not cover this";
  return `Writing a ${p.depth} answer from ${p.sourceCount} narration${p.sourceCount === 1 ? "" : "s"}`;
}

function wroteTitle(prose: string): string {
  const words = prose.trim().split(/\s+/).filter(Boolean).length;
  return `Wrote ${words} word${words === 1 ? "" : "s"}`;
}

/** A search hit as the reader would look it up. */
function describeHit(h: RetrievedHadith): string {
  return h.chapterName ? `${h.reference} (${h.chapterName})` : h.reference;
}

/** Close an expand step from what the expander actually returned. */
function closeExpandStep(
  step: StepHandle,
  before: readonly RetrievedHadith[],
  after: readonly RetrievedHadith[],
  steps: readonly { from: string; edge: string; to: string }[],
): void {
  const had = new Set(before.map((h) => h.hadithId));
  const added = after.filter((h) => !had.has(h.hadithId));
  const searches = steps.filter((s) => s.edge.startsWith("search:"));
  const links = steps.length - searches.length;
  step.done(
    added.length === 0
      ? "Nothing new turned up"
      : `Added ${added.length} more narration${added.length === 1 ? "" : "s"}`,
    [
      ...searches.map((s) => `Searched again for “${s.edge.slice("search:".length)}” (${s.to})`),
      links > 0 ? `Followed ${links} link${links === 1 ? "" : "s"} between related narrations` : "",
      ...added.map(describeHit),
    ],
  );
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

/** Run the judge inside its own step, so the verdict and its reason are shown. */
async function judgeStep(
  trail: Trail,
  llm: LlmClient,
  question: string,
  hadiths: readonly RetrievedHadith[],
  sources: string,
  meter: Meter,
): Promise<Sufficiency> {
  // No narrations, no judgement: the search step has already said so.
  if (hadiths.length === 0) return "none";
  const step = trail.start(
    "judge",
    `Checking whether ${hadiths.length === 1 ? "this narration answers" : `these ${hadiths.length} narrations answer`} the question`,
  );
  const result = await judge(llm, question, hadiths, sources, meter, (m) => step.model(m));
  if (result.failed) {
    step.fail("Could not judge the evidence, so treating it as only a partial answer");
    return result.verdict;
  }
  const title = {
    sufficient: "They answer the question directly",
    partial: "They only partly answer the question",
    none: "None of them address the question",
  }[result.verdict];
  step.done(title, [result.reason]);
  return result.verdict;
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
 * Reads “…”, «…» and "…". A quotation with an ellipsis is checked piece by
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

/** Quoted passages long enough to be a quotation of a text rather than a phrase. */
export function quotations(prose: string): string[] {
  return [...prose.matchAll(/“([^”]+)”|«([^»]+)»|"([^"\n]+)"/g)]
    .map((m) => m[1] ?? m[2] ?? m[3] ?? "")
    .filter((q) => q.split(/\.\.\.|…/).some((piece) => normaliseForQuote(piece).split(" ").filter(Boolean).length >= MIN_QUOTE_WORDS));
}

/** Round-robin merge, first occurrence wins. Exported for tests. */
export function interleave(lists: readonly (readonly RetrievedHadith[])[]): RetrievedHadith[] {
  const out: RetrievedHadith[] = [];
  const seen = new Set<string>();
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i += 1) {
    for (const list of lists) {
      const h = list[i];
      if (!h || seen.has(h.hadithId)) continue;
      seen.add(h.hadithId);
      out.push(h);
    }
  }
  return out;
}

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** A promise that never rejects, so an unused speculative search cannot
 *  surface as an unhandled rejection. */
function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
  return promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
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
 * Did the corpus actually support an answer?
 *
 * `none` is a first-class outcome, not an error. If refusing looked like
 * failure and answering looked like success, the system would be under quiet
 * pressure to answer — so it is modelled explicitly and rendered as a designed
 * state.
 *
 * ┌─ Why this is a model call and not a count ─────────────────────────────┐
 * │ The first version returned "sufficient" for three or more narrations.  │
 * │ Observed immediately: eight narrations retrieved for a question about  │
 * │ swallowing water during wudu, none of which addressed it — the answer  │
 * │ correctly said so at length while the metadata beside it said          │
 * │ "sufficient". A label that contradicts the prose it labels is worse    │
 * │ than no label, because the UI renders it as a confidence signal.       │
 * │                                                                       │
 * │ Retrieval similarity cannot settle this either: a narration can be     │
 * │ the closest thing in the corpus and still not bear on the question.    │
 * │ Judging relevance is a reading task, so it is given to the cheapest    │
 * │ model — `reflection` was already configured as a job for exactly this. │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * Fails toward `partial` rather than `sufficient`. If the judgement itself
 * errors, claiming the evidence was adequate is the one answer that could
 * mislead; admitting a gap cannot.
 */
async function judge(
  llm: LlmClient,
  question: string,
  hadiths: readonly RetrievedHadith[],
  sources: string,
  meter: { record: (u: TokenUsage) => void },
  onModel?: (model: string) => void,
): Promise<{ verdict: Sufficiency; reason: string; failed: boolean }> {
  if (hadiths.length === 0) return { verdict: "none", reason: "", failed: false };

  try {
    const verdict = await llm.complete({
      job: "reflection",
      system: [
        "You judge whether a set of narrations answers a question. You do not",
        "answer it yourself.",
        "",
        "Reply on one line: one word, then a dash, then one short sentence",
        "saying which numbered narrations bear on the question and why. The",
        "sentence is shown to the reader; never state a ruling in it.",
        "  sufficient — the narrations directly address what was asked",
        "  partial    — they bear on it but leave the specific question open",
        "  none       — they do not address what was asked at all",
        "",
        "Being close in subject is not the same as addressing the question. A",
        "narration about breaking a fast deliberately does not address an",
        "accident. A chain of narration with no text addresses nothing.",
      ].join("\n"),
      messages: [
        { role: "user", content: `Question: ${question}\n\nNarrations:\n${sources}` },
      ],
      onUsage: meter.record,
      ...(onModel ? { onModel } : {}),
    });

    return parseVerdict(verdict);
  } catch {
    // A failed judgement must not claim the evidence was adequate.
    return { verdict: "partial", reason: "", failed: true };
  }
}

/**
 * Read "word — reason". The word decides; the reason is only shown.
 *
 * Anything that does not start with `sufficient` or `none` is `partial`, as
 * before the reason existed: the format change must not make a malformed
 * reply read as adequate evidence. Exported for tests.
 */
export function parseVerdict(reply: string): { verdict: Sufficiency; reason: string; failed: false } {
  const text = reply.trim();
  // Leading bold is markup some models add; it is not a hedge.
  const word = text.replace(/^\*+\s*/, "").toLowerCase();
  const verdict: Sufficiency = word.startsWith("sufficient") ? "sufficient" : word.startsWith("none") ? "none" : "partial";
  const reason = text
    .replace(/^\**\s*(sufficient|partial|none)\b\**/i, "")
    .replace(/^[\s:—–\-.,]+/, "")
    .split("\n")[0]!
    .trim()
    .slice(0, 300);
  return { verdict, reason, failed: false };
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
 *   but the retriever reads only hadith vectors, so both go to the same
 *   search. When verses and tafsir are searchable, a model choosing among
 *   search tools starts to earn its cost over a fixed route — see adr-017.
 * - **The router is unmeasured.** Its tests check parsing and fallbacks, not
 *   how often it routes a real question correctly. The gold set (B1) should
 *   carry a route label per question.
 * - **History is a window, not memory.** The last few turns, clipped.
 */
