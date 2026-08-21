/**
 * Domain primitives.
 *
 * These are the value objects of the system — the small, always-valid types
 * that everything else is built from. They are branded, so a plain `string`
 * cannot be passed where a validated `HadithId` is expected; the compiler
 * catches the mix-up that would otherwise surface as an empty result set.
 */

import { z } from "zod";

/* ────────────────────────────────────────────────────────────────────────────
 * Language
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * The three languages this platform answers in.
 *
 * Deliberately a closed set. The upstream system stores `language` as a
 * free-form string and its own normaliser treats *anything unrecognised* as
 * Arabic — so a typo silently becomes an Arabic row. We refuse to inherit that
 * behaviour: see `normaliseLanguage`, which rejects rather than guesses.
 */
export const Language = z.enum(["ar", "ur", "en"]);
export type Language = z.infer<typeof Language>;

/** Languages that are written right-to-left. Drives layout, not just styling. */
export const RTL_LANGUAGES: ReadonlySet<Language> = new Set<Language>(["ar", "ur"]);

export const isRTL = (lang: Language): boolean => RTL_LANGUAGES.has(lang);

/**
 * Map an upstream language value onto our closed set.
 *
 * Live upstream data contains at least `ar`/`ur`/`en` and `urdu`/`english`,
 * because different importers used different conventions. We accept the known
 * spellings and return `null` for everything else so the caller can reject the
 * record loudly instead of filing it under the wrong language.
 */
export function normaliseLanguage(raw: string): Language | null {
  const value = raw.trim().toLowerCase();
  switch (value) {
    case "ar":
    case "ara":
    case "arabic":
      return "ar";
    case "ur":
    case "urd":
    case "urdu":
      return "ur";
    case "en":
    case "eng":
    case "english":
      return "en";
    default:
      return null;
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * Authenticity
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Authenticity grade.
 *
 * Upstream models this as a binary `ENUM('sahih','zaeef')` that *defaults* to
 * `sahih`, which means an ungraded hadith is indistinguishable from a graded
 * one. We mirror the vocabulary we are given rather than inventing gradations
 * that the source cannot actually support.
 *
 * `hasan` is absent on purpose. If the corpus gains a real grading vocabulary
 * upstream, add it here first — this enum is the gate.
 */
export const Grade = z.enum(["sahih", "zaeef"]);
export type Grade = z.infer<typeof Grade>;

/**
 * The only grades permitted to answer a question.
 *
 * Enforced at ingestion *and* again at query time. Defence in depth is
 * warranted here because the cost of a leak is a person receiving religious
 * guidance built on a weak narration.
 */
export const ANSWERABLE_GRADES: ReadonlySet<Grade> = new Set<Grade>(["sahih"]);

export const isAnswerable = (grade: Grade): boolean => ANSWERABLE_GRADES.has(grade);

/* ────────────────────────────────────────────────────────────────────────────
 * Identifiers
 * ────────────────────────────────────────────────────────────────────────── */

/** Stable upstream `Hadiths.id`, carried through as our canonical node key. */
export const HadithId = z.coerce.string().min(1).brand<"HadithId">();
export type HadithId = z.infer<typeof HadithId>;

/** Upstream `Hadithtranslations.id` — one per (hadith, language). */
export const TranslationId = z.coerce.string().min(1).brand<"TranslationId">();
export type TranslationId = z.infer<typeof TranslationId>;

/**
 * Human-facing citation string, e.g. "Sahih Bukhari 6708".
 *
 * Always displayed verbatim; never parsed to recover the number. Upstream has
 * several overlapping reference schemes and picking one apart here would
 * couple us to their numbering conventions.
 */
export const Reference = z.string().min(1).brand<"Reference">();
export type Reference = z.infer<typeof Reference>;

/* ────────────────────────────────────────────────────────────────────────────
 * Localised text
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Text that may exist in some languages but not others.
 *
 * Partial by design: each language is signed off independently upstream, so a
 * hadith can be verified in English months before its Urdu translation is.
 * A missing language is a normal state, not an error.
 */
export const LocalisedText = z.object({
  ar: z.string().optional(),
  ur: z.string().optional(),
  en: z.string().optional(),
});
export type LocalisedText = z.infer<typeof LocalisedText>;

/** Languages actually present on a localised value. */
export function availableLanguages(text: LocalisedText): Language[] {
  return Language.options.filter((lang) => {
    const value = text[lang];
    return typeof value === "string" && value.trim().length > 0;
  });
}
