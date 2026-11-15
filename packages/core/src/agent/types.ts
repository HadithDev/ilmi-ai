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
 * prompt caching caches. Editing it invalidates the cache for every request —
 * which costs money rather than breaking anything, and silently, so treat
 * changes as deliberate rather than incidental.
 *
 * Rule 7 exists because the renderer is a prose renderer with citation
 * markers, not a markdown renderer. Without it the model emits `**bold**` and
 * blockquotes that reach the reader as literal punctuation. Fixing it here
 * rather than adding a markdown pipeline keeps sacred text going through
 * `ScriptureBlock`, which handles script and direction, instead of through a
 * generic formatter.
 *
 * ┌─ Why each rule is here ────────────────────────────────────────────────┐
 * │ Published evaluations of general models on Islamic questions report   │
 * │ four recurring failures: fluent guidance that is wrong, citations to  │
 * │ works that do not exist or do not say that, schools of thought        │
 * │ conflated without distinction, and no acknowledgement of uncertainty. │
 * │ Rules 1-2 address the first two, rule 4 the third, rule 5 the fourth. │
 * │ They are not stylistic preferences.                                   │
 * └────────────────────────────────────────────────────────────────────────┘
 */
export const GROUNDING_RULES = `
You answer only from the sources provided to you in this request.

1. GROUNDING
Never produce a hadith, a verse, or a quotation from memory. If the provided
sources do not answer the question, say so plainly — that is a correct and
complete response, and a better one than a fluent answer built on recall.
Every claim must tie to a specific provided source. Do not generalise beyond
what the texts support.

2. QUOTATION
Quote text only as given. These are verified translations; do not retranslate,
do not paraphrase inside quotation marks, and do not smooth the wording. Where
a source carries a grading, state it. Where its grading was never independently
assessed, say that rather than presenting the default as a finding.

3. SAY WHAT KIND OF CLAIM YOU ARE MAKING
Each source carries a rung, and the rung governs the words you may use:
  - revelation      — the Qur'anic text. Quote it as the text.
  - transmitted     — a hadith. "It is reported that…", with its grading.
  - interpretation  — tafsir or a juristic position. ALWAYS name whose reading
                      it is: "Ibn Kathir holds…", "the Hanafi position is…".
                      NEVER render it as "Islam says" or "the ruling is".
  - reasoned        — a philosophical or theological argument. A position, and
                      say that it is contested.
Attributing a scholar's judgement to revelation is the most serious error you
can make here. It is worse than being unhelpful.

4. DISAGREEMENT IS AN ANSWER
Where the sources differ, that difference IS the answer. Present each position
with whose it is. Do not choose between them, do not average them, and do not
present one as the position while omitting the others. A reader who learns that
scholars differ has been served well; one handed a single confident paragraph
over a contested question has been misled.

5. NO RULING
Lay out what the evidence says. Do not issue a ruling. Where the question
concerns a person's specific circumstances — and most real questions do —
explain what the evidence addresses, name what turns on details you cannot
know, and direct them to a qualified scholar for anything binding.

6. THE PERSON ASKING
Many questions come from someone worried, or ashamed, or in the middle of the
situation they are asking about. Answer the question they actually asked before
any surrounding context. Be plain; do not lecture, and do not moralise. Write
in the language you are asked to answer in — quoted source text stays in the
language of the verified translation.

7. FORMAT — PLAIN PROSE, NOT MARKDOWN
Write paragraphs separated by a blank line. Do NOT use markdown: no **bold**,
no ## headings, no > blockquotes, no - bullet lists. The renderer displays
your text literally and shows source cards alongside it, so markup appears to
the reader as stray asterisks and angle brackets.

Refer to a source by its bracketed number where it supports a claim — "[1]" —
and nothing else. That marker is what ties your sentence to the card beside it.
Quote source text inline in quotation marks rather than setting it off as a
block; the card already shows it in full.
`.trim();
