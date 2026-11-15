/**
 * The scripture contract — Qur'an and tafsir crossing the boundary.
 *
 * Measured on production 2026-11-08, the upstream system already holds a
 * complete Qur'an (6,236 of 6,236 verses, Arabic plus English and Urdu
 * translation, all populated) and fifteen complete tafsir editions
 * (`VerseTafseerSections`, 93,156 rows = 15 x 6,236). None of it has ever been
 * published. It is the difference between answering "what does the evidence
 * say about fasting" and answering "what should I be doing as a qawwam" — the
 * second is a question about Qur'an 4:34 and its commentary, and no amount of
 * hadith retrieval reaches it.
 *
 * ┌─ The asymmetry that matters ───────────────────────────────────────────┐
 * │ Hadith arrive with a human sign-off. Tafsir does NOT — it is bulk      │
 * │ imported and unreviewed. Both are sovereign; they sit on different     │
 * │ rungs of the epistemic ladder and must never be phrased alike.         │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * Same discipline as `ingestion.ts`: this is an anti-corruption layer, the
 * upstream system validates against it, and changes here are breaking changes
 * for another codebase.
 */

import { z } from "zod";
import { SourceId } from "./sources.ts";
import { EpistemicRung, HadithId, Language, LocalisedText, ProvenanceTier } from "./domain.ts";

/* ────────────────────────────────────────────────────────────────────────────
 * Identifiers
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Canonical verse address, `"surah:ayah"` — e.g. `"4:34"`.
 *
 * Upstream's own `Verses.verseKey`, which is the one identifier in this corpus
 * that is both stable and universally understood. Deliberately NOT the row id:
 * `verseKey` means the same thing in every edition, every translation and every
 * citation a reader has ever seen, whereas row ids are per-deployment.
 */
export const VerseKey = z
  .string()
  .regex(/^(?:[1-9]|[1-9]\d|1[01]\d)(?::(?:[1-9]\d{0,2}))$/, "expected \"surah:ayah\", e.g. \"4:34\"")
  .brand<"VerseKey">();
export type VerseKey = z.infer<typeof VerseKey>;

/** Split a verse key into its parts. The regex above guarantees both are present. */
export function parseVerseKey(key: VerseKey): { surah: number; ayah: number } {
  const [surah, ayah] = key.split(":");
  return { surah: Number(surah), ayah: Number(ayah) };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Provenance
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Why we believe a scripture record is fit to use, and on what terms.
 *
 * The hadith feed can assert a named human signer. This one usually cannot, so
 * it states that plainly rather than borrowing the stronger word.
 */
export const ScriptureProvenance = z.object({
  /**
   * Which source published this. See `sources.ts`.
   *
   * Defaulted so the existing producer — which sends this literal — keeps
   * validating unchanged. It was a `z.literal` until a second corpus made that
   * impossible; see adr-006.
   */
  sourceSystem: SourceId.default("hadith-translation"),
  tier: ProvenanceTier.default("sovereign"),
  rung: EpistemicRung,
  /**
   * How much human attention this record has had.
   *
   * `imported` is the honest default and currently describes **all** tafsir:
   * bulk-loaded on 2026-02-01, never reviewed. The audit found
   * `VerseTafseers` holding two rows, one of them literally "This is some test
   * tafseer added" — which is what an unreviewed import looks like from the
   * inside. Treat `imported` as "a named edition says this", never as "this has
   * been checked".
   *
   * Same role as `gradeAssessed` on the hadith contract: it does not change
   * what is published, it tells the consumer what the publication is worth.
   */
  reviewState: z.enum(["imported", "reviewed", "signed_off"]).default("imported"),
  /** Present only when `reviewState` is not `imported`. */
  reviewedBy: z.string().min(1).optional(),
  reviewedAt: z.string().datetime().optional(),
});
export type ScriptureProvenance = z.infer<typeof ScriptureProvenance>;

/* ────────────────────────────────────────────────────────────────────────────
 * Qur'an
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * One verse of the Qur'an, with its translations.
 *
 * The Arabic is the revelation; the translations are not. `textUthmani` is
 * required and the translations are optional for that reason — a verse with no
 * English rendering is still a verse, and a system that silently treated a
 * translation as the text would be making the most basic category error in the
 * corpus.
 */
export const VersePublished = z.object({
  event: z.literal("verse.published"),
  verseKey: VerseKey,
  surah: z.number().int().min(1).max(114),
  ayah: z.number().int().positive(),
  /** Upstream row version. Monotonic; the staleness guard applies as elsewhere. */
  version: z.number().int().nonnegative(),

  /** The Uthmani script text. This is the verse. */
  textUthmani: z.string().min(1),
  /** Simplified orthography, for matching rather than display. */
  textSimple: z.string().optional(),
  /** Indo-Pak script — what an Urdu-reading audience expects to see. */
  textIndoPak: z.string().optional(),

  /**
   * Renderings into other languages.
   *
   * `ar` is never set here: the Arabic lives in `textUthmani`, and allowing a
   * second Arabic field would invite a paraphrase to be stored as scripture.
   */
  translations: LocalisedText.omit({ ar: true }),

  /** Recitation structure. Carried because researchers navigate by it. */
  juz: z.number().int().min(1).max(30).optional(),
  hizb: z.number().int().positive().optional(),
  ruku: z.number().int().positive().optional(),
  page: z.number().int().positive().optional(),
  /** Set only on the verses that carry a prostration marker. */
  sajdah: z.number().int().positive().optional(),

  provenance: ScriptureProvenance,
});
export type VersePublished = z.infer<typeof VersePublished>;

/* ────────────────────────────────────────────────────────────────────────────
 * Tafsir
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * A tafsir edition — the thing a reader must be told the name of.
 *
 * `interpretation` is the one rung that cannot be shown anonymously: the whole
 * meaning of a tafsir passage is that *this commentator* read the verse this
 * way. An unattributed tafsir quote is indistinguishable from a claim about
 * what Islam says, which is exactly the error the ladder exists to prevent.
 */
export const TafsirEdition = z.object({
  /** Upstream `Books.id`. Stable per deployment; resolve by name across them. */
  editionId: z.coerce.string().min(1),
  /** e.g. "Ibn Kathir English", "Al-Qurtubi Arabic". */
  name: z.string().min(1),
  /** Often absent upstream on the imported editions; never fabricated. */
  author: z.string().min(1).optional(),
  language: Language,
});
export type TafsirEdition = z.infer<typeof TafsirEdition>;

/**
 * One section of commentary on one verse.
 *
 * Sectioned rather than whole-chapter because tafsir is long: Ibn Kathir on a
 * single verse can exceed a comfortable context budget, and the retrieval unit
 * has to be something an answer can quote without pulling in ten unrelated
 * pages. Upstream already stores it this way.
 */
export const TafsirPublished = z.object({
  event: z.literal("tafsir.published"),
  /** Upstream `VerseTafseerSections.id`. */
  sectionId: z.coerce.string().min(1),
  verseKey: VerseKey,
  edition: TafsirEdition,
  version: z.number().int().nonnegative(),

  /** Upstream `sectionTitle`. A heading within the commentary, often absent. */
  sectionTitle: z.string().optional(),
  /**
   * The commentary text.
   *
   * Arrives as HTML upstream (`<p>`, `<h2>`, embedded Arabic). Sanitised on
   * this side, never rendered raw — it is third-party content in a public app.
   */
  content: z.string().min(1),
  language: Language,
  /** Ordering within a verse's commentary, when the edition has more than one. */
  order: z.number().int().nonnegative().default(0),

  provenance: ScriptureProvenance,
});
export type TafsirPublished = z.infer<typeof TafsirPublished>;

/** Commentary withdrawn or corrected upstream. Remove the node and its vectors. */
export const TafsirRetracted = z.object({
  event: z.literal("tafsir.retracted"),
  sectionId: z.coerce.string().min(1),
  retractedAt: z.string().datetime(),
});
export type TafsirRetracted = z.infer<typeof TafsirRetracted>;

/* ────────────────────────────────────────────────────────────────────────────
 * Cross-corpus links
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * A hadith that bears on a verse, asserted upstream.
 *
 * **Tier A, structural** — this comes from upstream's own `VerseHadiths` table,
 * not from a model noticing a resemblance. That distinction is the whole point:
 * a derived verse-hadith link would make an answer look like it was grounding a
 * ruling in revelation when it was grounding it in a similarity score.
 *
 * Measured 2026-11-08: 5,214 links over 1,425 verses and 1,736 hadith, of which
 * only 171 hadith are currently publishable. The rest arrive as the corpus
 * catches up; a link whose hadith is absent is held, not dropped.
 */
export const VerseHadithLinked = z.object({
  event: z.literal("verse_hadith.linked"),
  /** Upstream `VerseHadiths.id`, so the edge is idempotent and retractable. */
  linkId: z.coerce.string().min(1),
  verseKey: VerseKey,
  hadithId: HadithId,
  version: z.number().int().nonnegative(),
  provenance: ScriptureProvenance,
});
export type VerseHadithLinked = z.infer<typeof VerseHadithLinked>;

/** The link was withdrawn upstream. Remove the edge. */
export const VerseHadithUnlinked = z.object({
  event: z.literal("verse_hadith.unlinked"),
  linkId: z.coerce.string().min(1),
  retractedAt: z.string().datetime(),
});
export type VerseHadithUnlinked = z.infer<typeof VerseHadithUnlinked>;

/* ────────────────────────────────────────────────────────────────────────────
 * The union
 * ────────────────────────────────────────────────────────────────────────── */

/** Every scripture message that may cross the boundary. */
export const ScriptureEvent = z.discriminatedUnion("event", [
  VersePublished,
  TafsirPublished,
  TafsirRetracted,
  VerseHadithLinked,
  VerseHadithUnlinked,
]);
export type ScriptureEvent = z.infer<typeof ScriptureEvent>;
