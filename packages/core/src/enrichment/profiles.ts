/**
 * How much enrichment a corpus gets.
 *
 * ┌─ The arithmetic that forces this ──────────────────────────────────────┐
 * │ The full treatment is ~30 vectors per item: matn, summary, 4-7        │
 * │ generated questions and 2-4 scenarios, each in three languages.       │
 * │                                                                       │
 * │   hadith   300,000 narrations          ~9M vectors    ~36 GB          │
 * │   books    8,500 x ~1,000 passages   ~255M vectors    ~1 TB          │
 * │                                                                       │
 * │ The second does not fit on one Neo4j node, and it is also             │
 * │ unnecessary: a book's prose is already far closer to how a person     │
 * │ writes than a 7th-century matn is, so the vocabulary gap that         │
 * │ justifies generated questions is much narrower.                       │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * Hence a profile per corpus, from the start. Retrofitting it would mean
 * rewriting the pipeline books were already flowing through.
 * See `.claude/kb/decisions/adr-009-corpus-enrichment-profiles.md`.
 */

import type { VectorKind } from "@ilmi/contracts";

export type CorpusKind = "hadith" | "verse" | "tafsir" | "passage";

export interface EnrichmentProfile {
  /** Whether to make a model call at all, or only embed existing text. */
  readonly generate: boolean;
  /** Which vector kinds this corpus produces. */
  readonly kinds: readonly VectorKind[];
  readonly why: string;
}

export const PROFILES: Record<CorpusKind, EnrichmentProfile> = {
  hadith: {
    generate: true,
    kinds: ["matn", "question", "scenario", "summary"],
    why:
      "Short, discrete, finite, and the vocabulary gap is severe — a user's " +
      "sentence and a 7th-century matn share no content words. Worth a model " +
      "call each.",
  },

  verse: {
    generate: false,
    kinds: ["matn"],
    why:
      "The Qur'anic text is not ours to paraphrase into a question. Embedding " +
      "the verse and its verified translations is the whole of it — a generated " +
      "'question this verse answers' would be interpretation wearing the " +
      "clothing of metadata.",
  },

  tafsir: {
    generate: false,
    kinds: ["matn"],
    why:
      "Commentary already explains, in prose a person can match against. " +
      "93,153 sections also make a model call each a poor trade for a corpus " +
      "that is unreviewed to begin with.",
  },

  passage: {
    generate: false,
    kinds: ["matn"],
    why:
      "Books: three orders of magnitude more passages than hadith, and prose " +
      "already close to how people write. Chunk and embed its own text. " +
      "Generated questions here would be ~255M vectors, around a terabyte.",
  },
};

export const profileFor = (corpus: CorpusKind): EnrichmentProfile => PROFILES[corpus];
