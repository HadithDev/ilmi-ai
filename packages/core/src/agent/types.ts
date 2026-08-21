/**
 * The answering agent — contract and rules.
 *
 * Plans, retrieves, judges whether the evidence is sufficient, and either goes
 * again or writes the answer. Bounded iteration, not open-ended wandering —
 * the loop is capped so latency stays predictable and a confused question
 * cannot spend unbounded money.
 */

import type { AskRequest, AskResponse, AskStreamEvent } from "@ilmi/contracts";

/**
 * Maximum retrieval rounds per question.
 *
 * Three is enough for the realistic case — an initial attempt, a reformulation
 * after reflection finds a gap, and one more. Beyond that the loop is usually
 * not converging, and answering honestly that the evidence is thin beats
 * spending another round to say the same thing more expensively.
 */
export const MAX_RETRIEVAL_ROUNDS = 3;

export interface Agent {
  /** Answer in one shot. Used by non-streaming channels such as Telegram. */
  answer(request: AskRequest, conversationId: string): Promise<AskResponse>;
  /** Answer incrementally. Citations are emitted before the prose they
   *  support, so source cards render while the answer is still arriving. */
  answerStream(request: AskRequest, conversationId: string): AsyncIterable<AskStreamEvent>;
}

/**
 * The grounding rules, stated once.
 *
 * Kept as a constant rather than inlined into a prompt template because these
 * are product rules, not prompt wording — they belong somewhere a reader can
 * find them, and somewhere a test can assert on them.
 *
 * This text is the stable prefix of every generation request and is what
 * prompt caching caches. Editing it invalidates the cache for every request,
 * so treat changes as deliberate rather than incidental.
 */
export const GROUNDING_RULES = `
You answer only from the ahadith provided to you in this request.

- Never produce a hadith from memory. If the provided evidence does not answer
  the question, say so plainly. That is a correct and complete response.
- Every claim must tie to a specific provided hadith. Do not generalise beyond
  what the texts support.
- Quote hadith text only as given. These are verified translations; do not
  retranslate, paraphrase inside quotation marks, or smooth the wording.
- Provide religious context and evidence. Do not issue a ruling, and do not
  resolve scholarly disagreement by choosing a side. Where a question concerns
  a person's specific situation, lay out what the evidence says and direct them
  to a qualified scholar for a binding answer.
- Write in the language you are asked to answer in. Quoted hadith text stays in
  the language of the verified translation.
`.trim();
