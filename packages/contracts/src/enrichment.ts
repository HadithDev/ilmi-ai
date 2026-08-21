/**
 * Enrichment output — what the model produces for one hadith at ingestion.
 *
 * This schema does double duty: it validates the model's response *and* is
 * handed to the model as its structured-output schema. One definition, so
 * "what we asked for" and "what we accept" cannot drift apart.
 *
 * Enrichment runs offline, once per hadith, and is deliberately narrow in what
 * it is allowed to assert. It may describe a hadith. It may not rule on one.
 */

import { z } from "zod";
import { HadithId, Language } from "./domain.ts";

/** A phrase in each language we serve. Required here — unlike stored text,
 *  generated content is produced for all three at once. */
const AllLanguages = z.object({
  ar: z.string(),
  ur: z.string(),
  en: z.string(),
});

const AllLanguageLists = z.object({
  ar: z.array(z.string()),
  ur: z.array(z.string()),
  en: z.array(z.string()),
});

/* ────────────────────────────────────────────────────────────────────────── */

export const ConceptMention = z.object({
  /** Canonical English name; resolved against existing Concept nodes by
   *  embedding similarity during linking, not trusted as a new node outright. */
  name: z.string().min(1),
  /** How central this concept is to the hadith, 0–1. Used to weight edges so
   *  a passing mention does not compete with the hadith's actual subject. */
  salience: z.number().min(0).max(1),
});
export type ConceptMention = z.infer<typeof ConceptMention>;

/**
 * A hint that two ahadith may be parallel narrations of the same event.
 *
 * Note what this is *not*: it carries no claim about which hadith governs. A
 * similarity observation about two texts is safe to derive automatically;
 * a ruling that one qualifies or abrogates the other is not, and arrives over
 * the ingestion contract already signed off by a scholar instead.
 */
export const CorroborationHint = z.object({
  targetHint: z.string().min(1),
  confidence: z.number().min(0).max(1),
});
export type CorroborationHint = z.infer<typeof CorroborationHint>;

export const EnrichmentOutput = z.object({
  hadithId: HadithId,

  /** Plain-language gloss. Displayed, and embedded for conceptual queries. */
  summary: AllLanguages,

  /**
   * The questions this hadith answers, phrased the way a person would ask.
   *
   * The highest-value field in the schema. A user asking "I ate by mistake,
   * is my fast broken?" shares almost no vocabulary with the hadith that
   * resolves it, so matching against the *matn* ranks it low. Each generated
   * question is embedded separately, giving the real phrasing something close
   * to match against.
   */
  answersQuestions: AllLanguageLists,

  /** Real-life situations the hadith speaks to. Becomes Scenario nodes, and
   *  is what situational questions actually match on. */
  scenarios: AllLanguageLists,

  concepts: z.array(ConceptMention),

  /** The juristic question at stake, in English, for placement in the ontology. */
  issue: z.string().min(1),

  /** Path through the curated fiqh hierarchy, general → specific,
   *  e.g. ["Ibadah", "Sawm", "Nullifiers", "Exceptions"]. */
  topicPath: z.array(z.string()),

  /** Qur'an references the hadith cites or is commonly read alongside. */
  quranRefs: z.array(z.object({ surah: z.number().int(), ayah: z.number().int() })),

  corroborationHints: z.array(CorroborationHint),
});
export type EnrichmentOutput = z.infer<typeof EnrichmentOutput>;

/**
 * A stored enrichment, tagged with how it was produced.
 *
 * Versioned because prompts and models change, and an enrichment produced by
 * one version is not comparable with another. When the version changes the
 * whole corpus is re-derived rather than patched — cheap to do, since every
 * raw payload is retained and the graph is rebuildable by replay.
 */
export const StoredEnrichment = z.object({
  output: EnrichmentOutput,
  /** Bumped whenever the prompt or schema changes. */
  enrichmentVersion: z.string().min(1),
  model: z.string().min(1),
  producedAt: z.string().datetime(),
});
export type StoredEnrichment = z.infer<typeof StoredEnrichment>;

/**
 * Every text on a hadith that gets its own vector.
 *
 * Multiple vectors per hadith, all resolving to the same node, so any angle of
 * approach can find it: a direct quote hits `matn`, a real-world phrasing hits
 * `question`, a situational description hits `scenario`.
 */
export const VectorKind = z.enum(["matn", "question", "scenario", "summary"]);
export type VectorKind = z.infer<typeof VectorKind>;

export const EmbeddingUnit = z.object({
  hadithId: HadithId,
  kind: VectorKind,
  language: Language,
  /** The exact text embedded. Retained so an index can be rebuilt without
   *  re-running enrichment. */
  text: z.string().min(1),
});
export type EmbeddingUnit = z.infer<typeof EmbeddingUnit>;
