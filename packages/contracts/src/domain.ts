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
 * Measured against production on 2026-11-08: live values are `ur` / `en` / `ar`
 * plus 263 rows of `es/it/pt/nl/ko/de` and 21 NULLs. The longer spellings below
 * are accepted defensively, not because they occur — an earlier version of this
 * comment claimed they did, and they do not.
 *
 * Everything unrecognised returns `null` so the caller can reject the record
 * loudly instead of filing Korean text under Arabic in a religious corpus.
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

/**
 * Which of our three languages a piece of text is written in.
 *
 * This is **script detection, not language identification**, and the
 * distinction matters: it reads the characters, never the words. That is
 * deliberate — a model-based guess costs a round trip and a token budget on
 * every question, and gets the one case that matters (Arabic script) no more
 * right than counting letters does.
 *
 * Arabic and Urdu share a script, so they are told apart by the letters Urdu
 * adds to it. The known failure: an Arabic question that quotes a Persian or
 * Urdu word containing one of those letters is read as Urdu. Accepted,
 * because the reverse default — answering an Urdu question in Arabic — is the
 * worse outcome for the reader, and because the question text itself is
 * echoed back to them either way.
 *
 * Falls back to `en`, which is what an empty box, a number, or a Latin
 * transliteration of an Arabic phrase all produce.
 */
export function detectLanguage(text: string): Language {
  // Arabic, Arabic Supplement, Arabic Extended-A, and the presentation forms
  // that a copy-paste from a PDF or an older site arrives as.
  const arabicScript = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
  // Letters Urdu uses and Arabic does not. ک and ہ are the common ones; the
  // retroflexes (ٹ ڈ ڑ) and ے are decisive when they appear.
  const urduOnly = /[\u0679\u0688\u0691\u06BA\u06BE\u06C1\u06C2\u06C3\u06D2\u06AF\u0686\u067E\u0698\u06A9\u06CC]/;
  const latin = /[A-Za-z]/g;

  const arabicCount = (text.match(arabicScript) ?? []).length;
  if (arabicCount === 0) return "en";
  // A couple of Arabic words inside an English sentence — a quoted phrase, a
  // name — is still an English question. The script has to carry the text.
  if (arabicCount <= (text.match(latin) ?? []).length) return "en";

  return urduOnly.test(text) ? "ur" : "ar";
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

/* ────────────────────────────────────────────────────────────────────────────
 * Epistemic typing
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * What *kind* of claim a piece of knowledge is.
 *
 * This is the axis that provenance alone cannot express. A verified hadith and
 * a verified passage of Ibn Kathir are both sovereign, human-sourced and
 * citable — and they are not the same kind of statement. One is a transmitted
 * report about what the Prophet ﷺ said; the other is one named scholar's
 * reading of a verse.
 *
 * Presenting them identically is a category error with religious consequences:
 * "Islam says X" when X is a commentator's opinion misattributes a human
 * judgment to revelation. So the rung travels with every node and every edge,
 * and the answer layer is forbidden from phrasing a lower rung in a higher
 * rung's language.
 *
 * Ordered from least to most contestable. `rungRank` depends on this order.
 */
export const EpistemicRung = z.enum([
  /** The Qur'anic text itself. Not in dispute, quotable verbatim. */
  "revelation",
  /** A hadith — a transmitted report, carrying a chain and a grading. */
  "transmitted",
  /** Tafsir, fiqh, a madhhab position. Always attributed to a named scholar. */
  "interpretation",
  /** Falsafa, kalam. Contested by nature; stated with its counter-positions. */
  "reasoned",
  /** Machine-derived or web-sourced. Never a citation; may only point at the above. */
  "derived",
]);
export type EpistemicRung = z.infer<typeof EpistemicRung>;

/** Position in the ladder, 0 = revelation. Lower is less contestable. */
export const rungRank = (rung: EpistemicRung): number => EpistemicRung.options.indexOf(rung);

/**
 * Rungs that may be quoted as evidence for a religious claim.
 *
 * `interpretation` is present but carries an obligation rather than a licence:
 * it may be cited only *with* its attribution. `reasoned` and `derived` may
 * inform a direction of enquiry and never support a conclusion.
 */
export const CITABLE_RUNGS: ReadonlySet<EpistemicRung> = new Set<EpistemicRung>([
  "revelation",
  "transmitted",
  "interpretation",
]);

export const isCitableRung = (rung: EpistemicRung): boolean => CITABLE_RUNGS.has(rung);

/** Rungs that must never appear without a named human attached to the claim. */
export const REQUIRES_ATTRIBUTION: ReadonlySet<EpistemicRung> = new Set<EpistemicRung>([
  "interpretation",
  "reasoned",
]);

/* ────────────────────────────────────────────────────────────────────────────
 * Provenance tier
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Where a piece of knowledge came from, and therefore whether we vouch for it.
 *
 * Orthogonal to `EpistemicRung`: a tafsir passage can be sovereign (a sourced
 * edition we hold) or fed (a summary found on a website). Both are
 * `interpretation`; only one may be cited.
 */
export const ProvenanceTier = z.enum([
  /** From the Hadith Translation system or a sourced edition we hold. Citable. */
  "sovereign",
  /** Web research or model inference. A lead, never evidence. */
  "fed",
]);
export type ProvenanceTier = z.infer<typeof ProvenanceTier>;

/**
 * The tier of a traversal path.
 *
 * **The single most important rule in the system.** Fed data is more dangerous
 * as a *connector* than as a source: if a model-derived edge joins two
 * genuinely sovereign narrations, both endpoints check out, the citations look
 * impeccable, and the reasoning that joined them was invention. Checking the
 * endpoints catches nothing.
 *
 * So a path carries the lowest tier of anything along it — nodes *and* edges.
 * One fed hop makes the whole chain fed.
 */
export function pathTier(tiers: readonly ProvenanceTier[]): ProvenanceTier {
  return tiers.includes("fed") ? "fed" : "sovereign";
}

/** The weakest (highest-numbered) rung along a path. */
export function pathRung(rungs: readonly EpistemicRung[]): EpistemicRung {
  return rungs.reduce<EpistemicRung>(
    (weakest, rung) => (rungRank(rung) > rungRank(weakest) ? rung : weakest),
    "revelation",
  );
}

/**
 * May a path support a citation?
 *
 * Both conditions, because they fail independently: a sovereign path through
 * `reasoned` nodes is well-sourced philosophy, not evidence; a fed path through
 * `transmitted` nodes is an unverified claim about a hadith.
 */
export function isCitablePath(
  tiers: readonly ProvenanceTier[],
  rungs: readonly EpistemicRung[],
): boolean {
  return pathTier(tiers) === "sovereign" && isCitableRung(pathRung(rungs));
}

/* ────────────────────────────────────────────────────────────────────────────
 * Verification level
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * How much checking the *text* of a narration has had.
 *
 * Not a rung and not a tier — a third thing, and it took a corpus audit to see
 * why it has to be separate. Upstream has two completion states:
 *
 *   `ai_checked`      stage reached PROCESSED. A checking agent confirmed the
 *                     text really is the narration it claims to be, against
 *                     sunnah.com. No person has read it.
 *   `human_verified`  the same, plus a named person signed it off.
 *
 * Both are `transmitted` and both are `sovereign` — the claim is the same kind
 * of claim from the same source. What differs is who checked it, and a reader
 * asking a religious question is entitled to know which. Measured 2026-11-08:
 * 129,363 translations are PROCESSED and only 22,537 carry a human sign-off,
 * so collapsing the two would silently present 106,826 machine-checked texts
 * as though a scholar had read them.
 *
 * Ordered weakest-first, so a comparison is an index comparison.
 */
export const VerificationLevel = z.enum(["ai_checked", "human_verified"]);
export type VerificationLevel = z.infer<typeof VerificationLevel>;

export const verificationRank = (level: VerificationLevel): number =>
  VerificationLevel.options.indexOf(level);

/** Is `level` at least as checked as `minimum`? */
export const meetsVerification = (
  level: VerificationLevel,
  minimum: VerificationLevel,
): boolean => verificationRank(level) >= verificationRank(minimum);
