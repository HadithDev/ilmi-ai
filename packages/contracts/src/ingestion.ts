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
import { SourceId } from "./sources.ts";
import {
  Grade,
  HadithId,
  Language,
  Reference,
  TranslationId,
  VerificationLevel,
} from "./domain.ts";
import {
  TafsirPublished,
  TafsirRetracted,
  VerseHadithLinked,
  VerseHadithUnlinked,
  VersePublished,
} from "./scripture.ts";

/* ────────────────────────────────────────────────────────────────────────────
 * Provenance
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Why we believe this text is fit to answer with.
 *
 * ┌─ This widened, deliberately, and the widening is the risk ─────────────┐
 * │ Originally only a named human sign-off crossed this boundary, so       │
 * │ `signedOffBy` was required. The corpus made that untenable: measured   │
 * │ 2026-11-08, 129,363 translations have reached upstream's terminal      │
 * │ `PROCESSED` stage and only 22,537 of them carry a human sign-off.      │
 * │ Four of the six canonical collections have ZERO.                       │
 * │                                                                       │
 * │ So `verification` is now explicit rather than implied, and the signer  │
 * │ fields are optional *because they are genuinely absent* — not because  │
 * │ they became unimportant.                                              │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * What `PROCESSED` actually guarantees, from the upstream vault: a checking
 * agent confirmed the text is the narration it claims to be. It does NOT mean
 * a person read it, and it does not mean the media was inspected. Treat
 * `ai_checked` as "machine-confirmed against the source", which is real
 * assurance and is not scholarly review.
 *
 * The refinement is the load-bearing part: claiming `human_verified` without
 * naming the human is rejected at the door. An unnamed sign-off is not a
 * sign-off — the whole value of the claim is that someone is answerable for it.
 */
export const Provenance = z
  .object({
    /** Upstream stage at emission. Recorded for audit; not used for filtering. */
    stage: z.string(),
    /**
     * How much checking the text has had. See `VerificationLevel`.
     *
     * Defaulted to the weaker value so an older producer that cannot send it
     * is assumed machine-checked rather than assumed reviewed. The same
     * conservative-default discipline as `gradeAssessed`.
     */
    verification: VerificationLevel.default("ai_checked"),
    /** Present only when `verification` is `human_verified`. */
    signedOffAt: z.string().datetime().optional(),
    /** Display name of the person who signed off, when there is one. */
    signedOffBy: z.string().min(1).optional(),
    /**
     * Which source published this. See `sources.ts`.
     *
     * Defaulted so the existing producer — which sends this literal — keeps
     * validating unchanged. It was a `z.literal` until a second corpus made that
     * impossible; see adr-006.
     */
    sourceSystem: SourceId.default("hadith-translation"),
  })
  .refine(
    (p) => p.verification !== "human_verified" || (Boolean(p.signedOffBy) && Boolean(p.signedOffAt)),
    {
      message: "human_verified requires signedOffBy and signedOffAt — an unnamed sign-off is not one",
      path: ["signedOffBy"],
    },
  );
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
  /**
   * Free text. Legacy — prefer `chapter`.
   *
   * Retained because the producer currently sends only this, and dropping it
   * would break a deployed codebase. New consumers should read `chapter` and
   * fall back to this.
   */
  chapterName: z.string().optional(),
  /**
   * Which kitab of the collection this narration sits in.
   *
   * ┌─ Why this exists ──────────────────────────────────────────────────────┐
   * │ The two publishable books store this in DIFFERENT upstream columns,    │
   * │ and the producer reads only one of them. Measured 2026-11-08:          │
   * │                                                                       │
   * │   Sunan Nasai    chapterName 5,181/5,181   bookVolumeId     0         │
   * │   Sahih Bukhari  chapterName     0/2,526   bookVolumeId 2,526/2,526   │
   * │                                                                       │
   * │ So every publishable Bukhari event ships with no topical structure at  │
   * │ all, silently — the field is optional, so nothing complains.           │
   * └────────────────────────────────────────────────────────────────────────┘
   *
   * This is not a cosmetic gap. "Is my fast still valid if I did X" is
   * answered out of *The Book of Fasting*; "what should I be doing as a
   * qawwam" out of *The Book of Wedlock*. The kitab is the strongest topical
   * signal the corpus has, and the only one that is complete — upstream's own
   * `Hadithtopics` table holds 1 row and `Hadithkeywords` 26, corpus-wide.
   *
   * `source` records which column it came from, so a consumer can tell a real
   * kitab from a volume label without re-deriving the mapping.
   */
  chapter: z
    .object({
      name: z.string().min(1),
      nameArabic: z.string().min(1).optional(),
      /** Kitab number within the collection, where upstream has one. */
      number: z.number().int().positive().optional(),
      source: z.enum(["chapterName", "bookVolume"]),
    })
    .optional(),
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

/**
 * Every message the worker may receive, hadith feed and scripture feed alike.
 *
 * One union rather than two queues because the two feeds are not independent:
 * a `verse_hadith.linked` edge needs both a Verse and a Hadith to exist, and
 * ordering across two queues cannot be reasoned about. One stream, one
 * staleness rule, one dead-letter path.
 *
 * `IngestionEvent` stays exported unchanged — the upstream producer validates
 * hadith payloads against it and must not be forced to know about scripture.
 */
export const InboundEvent = z.discriminatedUnion("event", [
  TranslationSignedOff,
  TranslationRetracted,
  RelationSignedOff,
  RelationRetracted,
  VersePublished,
  TafsirPublished,
  TafsirRetracted,
  VerseHadithLinked,
  VerseHadithUnlinked,
]);
export type InboundEvent = z.infer<typeof InboundEvent>;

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
