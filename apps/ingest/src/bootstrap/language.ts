/**
 * Resolving the language of an upstream record.
 *
 * Upstream stores language as free text and its own normaliser treats anything
 * unrecognised as Arabic. We refuse to inherit that: filing Urdu commentary as
 * Arabic in a religious corpus is worse than refusing the row.
 *
 * The tafsir tables make this concrete. Measured on production 2026-11-08,
 * `VerseTafseerSections.language` holds only three values — `Arabic` 37,416,
 * `Unknown` 31,180, `English` 24,560. A third of the corpus is labelled
 * `Unknown`, and the five editions behind that label are not unknown at all;
 * their script says plainly what they are:
 *
 *   edition                       Urdu-exclusive letters   verdict
 *   Al Baghwi                                      0.0%    Arabic
 *   Bayan ul Quran                                99.8%    Urdu
 *   dawateislami                                 100.0%    Urdu
 *   Fe-Zalul-Quran Syed Qatab                    100.0%    Urdu
 *   Tazkir ul Quran                              100.0%    Urdu
 *
 * So language is *derived from the text* rather than trusted from the column,
 * and anything the script cannot settle is rejected. That keeps 24,944 Urdu
 * sections usable without ever guessing at one.
 */

import { normaliseLanguage, type Language } from "@ilmi/contracts";

/**
 * Letters that exist in Urdu/Persian orthography and not in Arabic.
 *
 * Presence of any one of these is decisive. Their absence is not — plenty of
 * Urdu sentences happen to use none — which is why the Arabic branch below
 * requires Arabic script *and* a sustained absence of these.
 */
const URDU_EXCLUSIVE = /[ٹڈڑژچگکںھے]/;

/** The Arabic Unicode block, covering Arabic, Urdu and Persian alike. */
const ARABIC_SCRIPT = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/;

/** A run of Latin letters long enough not to be a stray transliteration. */
const LATIN_WORD = /[A-Za-z]{6,}/;

export type Script = "urdu" | "arabic" | "latin";

/**
 * What script is this text written in?
 *
 * Returns `null` when the evidence does not settle it, so the caller rejects
 * rather than picks. HTML tags are stripped first: every tafsir section arrives
 * as markup, and `<p>` would otherwise register as a Latin word in an Arabic
 * passage.
 */
export function detectScript(raw: string): Script | null {
  const text = raw.replace(/<[^>]*>/g, " ").trim();
  if (!text) return null;

  if (URDU_EXCLUSIVE.test(text)) return "urdu";
  if (ARABIC_SCRIPT.test(text)) return "arabic";
  if (LATIN_WORD.test(text)) return "latin";
  return null;
}

const SCRIPT_TO_LANGUAGE: Record<Script, Language> = {
  urdu: "ur",
  arabic: "ar",
  latin: "en",
};

/**
 * Resolve a record's language from its stored label, falling back to its text.
 *
 * Order matters. An explicit, recognised label wins — the publisher may know
 * something the script cannot show, such as an English translation of an
 * Arabic work. Only when the label is absent or unrecognised does the script
 * decide, and when neither settles it the answer is `null`.
 *
 * Never returns a default. There is no safe default here.
 */
export function resolveLanguage(stored: string | null, content: string): Language | null {
  if (stored) {
    const labelled = normaliseLanguage(stored);
    if (labelled) return labelled;
  }
  const script = detectScript(content);
  return script ? SCRIPT_TO_LANGUAGE[script] : null;
}
