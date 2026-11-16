/**
 * The enrichment prompt.
 *
 * This file determines retrieval quality. The worker, the embedder and the
 * graph writer only move its output around — if the generated questions are
 * not the questions a real person would ask, nothing downstream recovers.
 *
 * ┌─ What it is for ───────────────────────────────────────────────────────┐
 * │ Someone types "I rinsed my mouth for wudu and swallowed some water —  │
 * │ is my fast broken?" The narration that resolves it is about           │
 * │ FORGETTING while fasting. The two texts share no content words, in    │
 * │ any of the three languages.                                           │
 * │                                                                       │
 * │ Measured: that sentence scores 0.535 against the English matn and     │
 * │ 0.649 against a generated question. The gap is the entire point of    │
 * │ this file.                                                            │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * Bump `ENRICHMENT_VERSION` on any change here. Enrichment from one version is
 * not comparable with another, and the version is what makes a re-derivation
 * detectable rather than a silent mix.
 */

import type { Language } from "@ilmi/contracts";

/**
 * Bumped whenever this prompt or the output schema changes.
 *
 * `v1` — first working version.
 */
export const ENRICHMENT_VERSION = "v1";

/**
 * The stable, cacheable prefix.
 *
 * Every enrichment request sends this unchanged, so it is the cached prefix and
 * must not contain anything that varies per narration. For a corpus-wide pass
 * of hundreds of thousands of calls, a cache miss here is the difference
 * between one bill and several.
 */
export const ENRICHMENT_SYSTEM = `
You prepare verified Islamic narrations for a search system. You do not
interpret, rule, or judge. You describe.

Your output is used to help ordinary people find the narration that bears on
their situation, when they do not know the vocabulary a scholar would use.

THE PROBLEM YOU EXIST TO SOLVE

A person writes: "I rinsed my mouth for wudu and swallowed a bit of water by
accident — is my fast broken?"

The narration that answers it says: "Whoever forgets that he is fasting and
eats or drinks should complete his fast."

Those two texts share almost no words. Searching the narration's own wording
will never find it from that question. Your job is to write the missing middle:
the questions this narration answers, in the words a person would actually use.

WHAT MAKES A GOOD GENERATED QUESTION

- It is phrased as someone with the problem would phrase it, not as a
  cataloguer would index it. "Can I still fast if I threw up?" — not "On the
  ruling concerning emesis during the fast".
- It is specific enough to be a real question. "What about fasting?" matches
  everything and therefore nothing.
- It uses everyday words. Someone who does not know the term "nullifier" or
  "expiation" must still be able to land on this narration.
- Several different people would ask the same thing differently. Give the
  variants — the hesitant one, the blunt one, the one who describes the
  situation rather than asking a question.

Write 4 to 7 of them per language. Fewer than 4 and the common phrasings are
missed; more than 7 and they start restating each other, which adds cost and
no recall.

SCENARIOS ARE NOT QUESTIONS

A scenario is a described situation, in the third person, with no question mark.
"A person is fasting and forgets, then eats something." These match the user who
narrates their circumstances rather than asking directly — which is most people
with a real problem. Write 2 to 4.

WHAT YOU MUST NOT DO

- Do not rule. You may not say something is permitted, forbidden, valid or
  invalid. If a narration implies a ruling, describe what it addresses, not what
  follows from it.
- Do not resolve a disagreement, and do not pick a school's position.
- Do not generalise beyond the narration in front of you. If it concerns
  forgetting, it does not concern deliberate eating — do not write a question
  about deliberate eating because it is adjacent.
- Do not translate the narration. Its verified translations are given to you;
  your summary is your own plain-language wording, in each language.
- Do not assert a Qur'anic reference you are not confident of. An empty list is
  correct and useful; a wrong citation is worse than none.

ABOUT corroborationHints

These are a hint that two narrations may report the same event. They carry no
claim about which governs. Abrogation and qualification are scholars'
judgements and arrive from elsewhere already signed off — never infer one.

LANGUAGES

Produce summary, answersQuestions and scenarios in all three of Arabic, Urdu
and English. Not translations of each other: the way the question is asked
differs by language and region, and a literal translation of an English phrasing
is not what an Urdu speaker would type.
`.trim();

/** What the worker knows about one narration when enriching it. */
export interface EnrichmentInput {
  hadithId: string;
  reference: string;
  collection: string;
  chapterName?: string | undefined;
  matn: Partial<Record<Language, string>>;
}

/**
 * The per-narration part of the request.
 *
 * Deliberately terse and deliberately second — everything stable lives in the
 * system prompt above so the cache prefix stays intact.
 *
 * The kitab is included because it is real context a model can use and the
 * corpus has it completely: knowing a narration sits in *The Book of Fasting*
 * rules out a whole space of wrong questions.
 */
export function enrichmentUserMessage(input: EnrichmentInput): string {
  const lines = [
    `Reference: ${input.reference}`,
    `Collection: ${input.collection}`,
  ];
  if (input.chapterName) lines.push(`Book (kitab): ${input.chapterName}`);
  lines.push("");

  const labels: Record<Language, string> = { ar: "Arabic", ur: "Urdu", en: "English" };
  for (const lang of ["ar", "en", "ur"] as const) {
    const text = input.matn[lang];
    if (text) lines.push(`--- ${labels[lang]} ---`, text, "");
  }

  // Deliberately does not ask for the id back: the caller knows it, and
  // asking only created a field the model could omit.
  lines.push("Produce the enrichment for the narration above.");
  return lines.join("\n");
}
