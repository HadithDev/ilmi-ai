/**
 * The ingestion contract — the boundary with the Hadith Translation system.
 *
 * This file is the anti-corruption layer. Upstream owns a large, evolving
 * schema shaped by its own editorial workflow; we accept a narrow, explicit
 * slice of it and translate at the door. Nothing here should mirror an
 * upstream table — it describes what *this* system needs to answer questions.
 *
 * ┌─ IMPORTANT ────────────────────────────────────────────────────────────┐
 * │ This schema has a consumer outside this repository. The upstream       │
 * │ system validates what it emits against these definitions, so changes   │
 * │ here are breaking changes for another codebase. Version deliberately.  │
 * └────────────────────────────────────────────────────────────────────────┘
 */

import { z } from "zod";
import { Grade, HadithId, Language, Reference, TranslationId } from "./domain.ts";

/* ────────────────────────────────────────────────────────────────────────────
 * Provenance
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Why we believe this text is fit to answer with.
 *
 * "Verified" means three different things upstream: the AI checker finished
 * (`AGENT_AI_CHECKED`), the pipeline reached its terminal state (`PROCESSED`),
 * or a named human signed the text off (`verifiedCheckedAt` set). Only the
 * third is strong enough for religious answers, so it is the only one that
 * appears here — `signedOffAt` and `signedOffBy` are required, not optional.
 */
export const Provenance = z.object({
  /** Upstream stage at emission. Recorded for audit; not used for filtering. */
  stage: z.string(),
  /** Timestamp of the human sign-off that triggered this event. */
  signedOffAt: z.string().datetime(),
  /** Display name of the person who signed off. The chain of transmission. */
  signedOffBy: z.string().min(1),
  sourceSystem: z.literal("hadith-translation"),
});
export type Provenance = z.infer<typeof Provenance>;

/* ────────────────────────────────────────────────────────────────────────────
 * Hadith-level facts
 * ────────────────────────────────────────────────────────────────────────── */

export const Narrator = z.object({
  id: z.coerce.string(),
  /** Arabic name as recorded upstream. */
  name: z.string(),
  nameEnglish: z.string().optional(),
  /** Position in the chain, 1-based. */
  order: z.number().int().positive(),
});
export type Narrator = z.infer<typeof Narrator>;

/**
 * Hadith-level metadata, repeated on every per-language event.
 *
 * Repeated rather than sent once because events for the same hadith may arrive
 * months apart and in any order — the first Urdu event must be able to create
 * the node without waiting for an English one that may never come.
 */
export const HadithFacts = z.object({
  hadithId: HadithId,
  grade: Grade,
  /**
   * Whether `grade` is a judgement or just an unset default.
   *
   * Upstream's grade column is a two-value enum that DEFAULTS to `sahih`, and
   * its importer sets it as a pure else-branch — anything not matching
   * /zaeef|da'if|weak/ becomes `sahih`, including an absent field. Nothing
   * writes it after import. Audited on 2026-10-03: 98.47% of the corpus reads
   * `sahih`, `zaeef` exists in only 6 of 40+ books, and Sunan Nasai — the only
   * book with any human sign-off, i.e. the only publishable one — has no
   * grading field at all in its source. So 100% of what currently arrives is
   * `sahih` by default, never by assessment.
   *
   * `false` therefore means "nobody graded this": do NOT treat it as an
   * authenticity guarantee. `ANSWERABLE_GRADES` remains the gate, but this flag
   * is what tells you whether that gate is resting on anything. Optional with a
   * conservative default so an older producer that cannot send it is assumed
   * unassessed rather than assumed verified.
   */
  gradeAssessed: z.boolean().default(false),
  reference: Reference,
  /** Collection name, e.g. "Sahih Bukhari". Resolved by name: upstream book
   *  ids differ per deployment and must never be hard-coded. */
  collection: z.string().min(1),
  /** Upstream `conventionalId` — sunnah.com's English-translation number. */
  conventionalId: z.string().optional(),
  /** Free text. Upstream has no hadith-chapter entity, only this string. */
  chapterName: z.string().optional(),
  narrators: z.array(Narrator).default([]),
  /** Flat topic labels from upstream. Not a hierarchy — the curated fiqh
   *  ontology is a separate, richer structure. */
  topics: z.array(z.string()).default([]),
  keywords: z.array(z.string()).default([]),
});
export type HadithFacts = z.infer<typeof HadithFacts>;

/* ────────────────────────────────────────────────────────────────────────────
 * Events
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * One signed-off translation of one hadith.
 *
 * The unit of ingestion is the *translation*, not the hadith, because each
 * language is a separate row upstream with its own reviewer and its own
 * sign-off. English can be answerable while Urdu is still in review.
 */
export const TranslationSignedOff = z.object({
  event: z.literal("translation.signed_off"),
  translationId: TranslationId,
  language: Language,
  /** Upstream row version. Monotonic per translation; see `isStale`. */
  version: z.number().int().nonnegative(),
  hadith: HadithFacts,
  /** The verified text in this language. */
  text: z.string().min(1),
  /** Chain of narrators as prose. Stored and displayed, never embedded —
   *  isnad text is long, near-identical across many ahadith, and would pull
   *  unrelated narrations together in vector space. */
  isnadText: z.string().optional(),
  provenance: Provenance,
});
export type TranslationSignedOff = z.infer<typeof TranslationSignedOff>;

/**
 * A translation is no longer fit to answer with.
 *
 * Emitted when a hadith is re-graded to `zaeef`, a translation is withdrawn,
 * or a sign-off is revoked. The consumer must remove the text, its embeddings
 * and any edges that depended on it. This is the case a nightly bulk re-import
 * handles badly and an event stream handles cleanly — the main argument for
 * push over pull.
 */
export const TranslationRetracted = z.object({
  event: z.literal("translation.retracted"),
  translationId: TranslationId,
  hadithId: HadithId,
  language: Language,
  version: z.number().int().nonnegative(),
  reason: z.enum(["regraded", "withdrawn", "signoff_revoked", "deleted"]),
  retractedAt: z.string().datetime(),
});
export type TranslationRetracted = z.infer<typeof TranslationRetracted>;

/**
 * A juristic relationship between two ahadith, signed off by a scholar.
 *
 * These are *never* derived in this system. Abrogation and qualification are
 * theological judgments, and there is nobody on this side of the boundary with
 * the standing to make them — so they arrive already reviewed, carrying the
 * identity of the reviewer, or they do not exist at all.
 */
export const RelationSignedOff = z.object({
  event: z.literal("relation.signed_off"),
  relationId: z.string().min(1),
  type: z.enum(["ABROGATES", "QUALIFIES", "APPARENT_CONFLICT", "EXPLAINS"]),
  from: HadithId,
  to: HadithId,
  /** The reviewer's stated reasoning. Shown in answers that rely on the edge. */
  evidence: z.string().min(1),
  reviewedBy: z.string().min(1),
  reviewedAt: z.string().datetime(),
});
export type RelationSignedOff = z.infer<typeof RelationSignedOff>;

/** A relationship was withdrawn or corrected. Remove the edge. */
export const RelationRetracted = z.object({
  event: z.literal("relation.retracted"),
  relationId: z.string().min(1),
  retractedAt: z.string().datetime(),
});
export type RelationRetracted = z.infer<typeof RelationRetracted>;

/** Every message that may cross the boundary. */
export const IngestionEvent = z.discriminatedUnion("event", [
  TranslationSignedOff,
  TranslationRetracted,
  RelationSignedOff,
  RelationRetracted,
]);
export type IngestionEvent = z.infer<typeof IngestionEvent>;

/* ────────────────────────────────────────────────────────────────────────────
 * Ordering
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Should this event be discarded as out-of-date?
 *
 * Events can arrive out of order after a retry or a replay. Versions are
 * monotonic per translation, so an event carrying a version we have already
 * applied is stale and must be dropped rather than reapplied — otherwise a
 * redelivered older payload silently reverts a correction.
 */
export function isStale(incomingVersion: number, appliedVersion: number | null): boolean {
  return appliedVersion !== null && incomingVersion <= appliedVersion;
}
