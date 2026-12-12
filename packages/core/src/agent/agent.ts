/**
 * The answering agent.
 *
 * Retrieves, generates, and refuses to let an answer cite something it did not
 * retrieve. Bounded by construction: one retrieval round, no reflection loop
 * yet — see "What this does not do" at the foot of the file.
 */

import {
  type AnswerMode,
  type AskRequest,
  type AskResponse,
  type AskStreamEvent,
  type Citation,
  type HadithCitation,
  type Sufficiency,
} from "@ilmi/contracts";
import { IlmiError } from "../errors.ts";
import type { LlmClient } from "../llm/client.ts";
import { effortForMode } from "../llm/models.ts";
import { createUsageMeter, type TokenUsage } from "../llm/usage.ts";
import type { Retriever, RetrievedHadith } from "../retrieval/index.ts";
import { GROUNDING_RULES, type Agent } from "./types.ts";

export interface AgentDeps {
  llm: LlmClient;
  retriever: Retriever;
}

export class UngroundedAnswerError extends IlmiError {
  readonly code = "ungrounded_answer";
}

/**
 * How many narrations reach the model.
 *
 * Mode-dependent because the modes want different things: `cite` wants the
 * most on-point narrations, `context` wants the surrounding evidence. Also a
 * context-budget decision — ten narrations in three languages is already
 * several thousand tokens, and padding it with weak matches dilutes the strong
 * ones rather than adding recall.
 */
const EVIDENCE_LIMIT: Record<AnswerMode, number> = {
  cite: 5,
  explain: 8,
  context: 12,
};

export function createAgent(deps: AgentDeps): Agent {
  /**
   * Gather evidence and build the prompt around it.
   *
   * Shared by both entrypoints so the streaming and non-streaming answers
   * cannot diverge — two code paths to the same answer is how two versions of
   * the truth get built by accident.
   */
  async function prepare(request: AskRequest, meter: { record: (u: TokenUsage) => void }) {
    const retrieved = await deps.retriever.retrieve({
      question: request.question,
      language: request.language,
      limit: EVIDENCE_LIMIT[request.mode],
    });

    const citations = retrieved.hadiths.map(toCitation);
    const sources = renderSources(retrieved.hadiths);
    const sufficiency = await judge(deps.llm, request.question, retrieved.hadiths, sources, meter);

    return {
      retrieved,
      citations,
      sufficiency,
      // Numbered from 1 so the markers in the prose line up with the source
      // cards a reader sees beside it.
      sources,
      allowedIds: new Set(retrieved.hadiths.map((h) => String(h.hadithId))),
    };
  }

  function userMessage(request: AskRequest, sources: string, sufficiency: Sufficiency): string {
    if (sufficiency === "none") {
      // Reached when narrations WERE retrieved but none addresses the question,
      // as well as when nothing was retrieved at all. Both are the same
      // instruction: do not improvise over evidence that does not fit.
      // No evidence reached the model, so there is nothing to ground an answer
      // in. It is told that explicitly rather than handed an empty source
      // block and left to improvise — which is precisely when a model invents.
      return [
        `Question (${request.language}): ${request.question}`,
        "",
        "NO VERIFIED SOURCES were found for this question in the corpus.",
        "Say so plainly, in one short paragraph. Do not answer from your own",
        "knowledge, do not cite anything, and do not speculate about what the",
        "answer might be. Suggest they ask a qualified scholar.",
      ].join("\n");
    }

    return [
      `Question (${request.language}): ${request.question}`,
      `Answer mode: ${request.mode}`,
      "",
      "SOURCES — these are the only texts you may use:",
      "",
      sources,
    ].join("\n");
  }

  return {
    async answer(request, conversationId): Promise<AskResponse> {
      // One meter for the whole answer. Generation is the visible call, but
      // judging sufficiency is a model call too, and a limit that counted only
      // what the reader can see would undercount every question.
      const meter = createUsageMeter();
      const { citations, sufficiency, sources, allowedIds } = await prepare(request, meter);

      const prose = await deps.llm.complete({
        job: "generation",
        system: GROUNDING_RULES,
        messages: [{ role: "user", content: userMessage(request, sources, sufficiency) }],
        effort: effortForMode(request.mode),
        onUsage: meter.record,
      });

      return {
        conversationId,
        answer: validateCitations(prose, allowedIds),
        language: request.language,
        mode: request.mode,
        citations,
        traversal: [],
        sufficiency,
        disclaimer: "context-not-fatwa",
        usage: meter.total,
      };
    },

    async *answerStream(request, conversationId): AsyncIterable<AskStreamEvent> {
      yield { type: "status", stage: "searching the corpus" };

      const meter = createUsageMeter();
      const { citations, sufficiency, sources, allowedIds } = await prepare(request, meter);

      // Citations before prose, so source cards render while the answer is
      // still arriving rather than making a reader wait to discover what it
      // was based on.
      yield { type: "citations", citations };
      yield { type: "status", stage: "writing" };

      let prose = "";
      for await (const delta of deps.llm.stream({
        job: "generation",
        system: GROUNDING_RULES,
        messages: [{ role: "user", content: userMessage(request, sources, sufficiency) }],
        effort: effortForMode(request.mode),
        onUsage: meter.record,
      })) {
        prose += delta;
        yield { type: "delta", text: delta };
      }

      // Validated AFTER streaming, which is the honest trade: a reader may
      // briefly see a marker that gets corrected in the final response. The
      // alternative is buffering the whole answer and losing streaming
      // entirely, and an unknown marker renders as inert text rather than a
      // false citation — the prose around it is still grounded.
      yield {
        type: "done",
        response: {
          conversationId,
          answer: validateCitations(prose, allowedIds),
          language: request.language,
          mode: request.mode,
          citations,
          traversal: [],
          sufficiency,
          disclaimer: "context-not-fatwa",
          // Read after the stream has drained: the adapters report usage on
          // the terminal frame, so reading it earlier gives zero.
          usage: meter.total,
        },
      };
    },
  };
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
): Promise<Sufficiency> {
  if (hadiths.length === 0) return "none";

  try {
    const verdict = await llm.complete({
      job: "reflection",
      system: [
        "You judge whether a set of narrations answers a question. You do not",
        "answer it yourself.",
        "",
        "Reply with exactly one word:",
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
    });

    const word = verdict.trim().toLowerCase();
    if (word.startsWith("sufficient")) return "sufficient";
    if (word.startsWith("none")) return "none";
    return "partial";
  } catch {
    // A failed judgement must not claim the evidence was adequate.
    return "partial";
  }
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
 * - **No reflection loop.** One retrieval round. `MAX_RETRIEVAL_ROUNDS` is 3
 *   and unused — the agent cannot notice a gap and search again, so a question
 *   needing two angles gets one.
 * - **No query transformation.** The question goes to the embedder as typed.
 *   Step-back and HyDE are configured as a job and not called.
 *   For a terse question ("fasting?") this will under-retrieve.
 * - **No conversation history.** Each question is answered alone; a follow-up
 *   referring to "it" has no referent.
 * - **Sufficiency is counted, not judged.** Three narrations is called
 *   sufficient regardless of whether they bear on the question.
 */
