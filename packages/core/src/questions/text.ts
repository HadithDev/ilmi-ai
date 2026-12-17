/**
 * Pure helpers for the question bank: cleaning a question, telling its language,
 * and turning each source's own engagement numbers into one comparable scale.
 * See .claude/kb/domain/question-bank.md.
 */

export type BankLanguage = "en" | "ur" | "ar";

/** What every source hands the collector. Author is deliberately absent. */
export interface CollectedQuestion {
  source: string;
  sourceId: string;
  url?: string | null;
  question: string;
  language?: string | null;
  topics?: string[];
  askedAt?: Date | null;
  score?: number | null;
  answers?: number | null;
  views?: number | null;
}

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'",
};

/** Stack Exchange titles arrive HTML-encoded ("Is it haram to &quot;like&quot;..."). */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    const lower = code.toLowerCase();
    if (lower.startsWith("#x")) return safeChar(parseInt(lower.slice(2), 16), whole);
    if (lower.startsWith("#") && lower !== "#39") return safeChar(parseInt(lower.slice(1), 10), whole);
    return ENTITIES[lower] ?? whole;
  });
}

function safeChar(code: number, fallback: string): string {
  return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : fallback;
}

/** Bounds a question's length so a pasted essay cannot become a "question". */
export const MAX_QUESTION_CHARS = 500;
/** Shorter than this is a word, not a question ("Salah?"). */
export const MIN_QUESTION_CHARS = 8;

/**
 * Tags, markup, links, e-mail addresses and phone numbers out; whitespace
 * collapsed. A question is stored for what it asks, and a phone number or an
 * address in it says something about a person instead.
 */
export function cleanQuestion(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = decodeEntities(String(raw))
    .replace(/<[^>]*>/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, " ")
    // Nine digits or more is a phone number; "Bukhari 5063" and "2:255" are not.
    .replace(/\+?\d[\d\s().-]{7,}\d/g, (m) => ((m.match(/\d/g) ?? []).length >= 9 ? " " : m))
    .replace(/\s+/g, " ")
    .trim();
  if (text.length < MIN_QUESTION_CHARS) return null;
  if (text.length <= MAX_QUESTION_CHARS) return text;
  // Cut at a word, so the stored text is never a broken word.
  const cut = text.slice(0, MAX_QUESTION_CHARS);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), MIN_QUESTION_CHARS)).trim() + "…";
}

// Letters only Urdu uses (ٹ ڈ ڑ ں ے ھ ہ ک گ چ پ ژ ی ۓ). Persian shares some of
// them, which is why a label from the source, when there is one, wins.
const URDU_ONLY = /[ٹڈڑںےھہۂۓ]/;
const ARABIC_SCRIPT = /[؀-ۿ]/g;
const LATIN = /[a-z]/gi;

/**
 * A source's own label first, then the script. Roman Urdu reads as English
 * here; telling them apart needs a model, and v1 does not spend one on it.
 * Anything that is neither English, Urdu nor Arabic returns null and is skipped.
 */
export function detectLanguage(text: string, label?: string | null): BankLanguage | null {
  const fromLabel = normaliseLabel(label);
  if (fromLabel !== undefined) return fromLabel;
  const arabicScript = (text.match(ARABIC_SCRIPT) ?? []).length;
  const latin = (text.match(LATIN) ?? []).length;
  if (arabicScript > latin) return URDU_ONLY.test(text) ? "ur" : "ar";
  if (latin > 0) return "en";
  return null;
}

/** undefined = no usable label, look at the script; null = labelled, but not a language we keep. */
function normaliseLabel(label?: string | null): BankLanguage | null | undefined {
  if (!label) return undefined;
  const l = String(label).trim().toLowerCase();
  if (["en", "eng", "english"].includes(l)) return "en";
  if (["ur", "urd", "urdu"].includes(l)) return "ur";
  if (["ar", "ara", "arabic"].includes(l)) return "ar";
  if (!l || l === "unknown") return undefined;
  return null;
}

/**
 * Each source's engagement as a percentile within that source, 0..1.
 *
 * Raw numbers cannot be compared: a Stack Exchange question with 40,000 views
 * and an IslamQA entry with no counter at all are both "asked a lot". Ranking
 * inside the source first puts every source on the same 0..1 scale. Ties share
 * a rank, and a source with no numbers at all gives everyone 0.5.
 */
export function percentiles(values: Array<number | null | undefined>): number[] {
  const present = values.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : null));
  const known = present.filter((v): v is number => v !== null).sort((a, b) => a - b);
  if (!known.length) return present.map(() => 0.5);
  if (known.length === 1) return present.map((v) => (v === null ? 0 : 1));
  return present.map((v) => {
    if (v === null) return 0;
    const below = lowerBound(known, v);
    const atOrBelow = upperBound(known, v);
    return (below + atOrBelow - 1) / 2 / (known.length - 1);
  });
}

function lowerBound(sorted: number[], v: number): number {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid]! < v) lo = mid + 1; else hi = mid; }
  return lo;
}
function upperBound(sorted: number[], v: number): number {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid]! <= v) lo = mid + 1; else hi = mid; }
  return lo;
}

/**
 * The single number a source's percentile is taken over. Views say most directly
 * how many people wanted the answer; votes and answers stand in where there are none.
 */
export function rawEngagement(q: Pick<CollectedQuestion, "views" | "score" | "answers">): number | null {
  if (typeof q.views === "number") return q.views;
  if (typeof q.score === "number" || typeof q.answers === "number") {
    return Math.max(0, q.score ?? 0) + 2 * (q.answers ?? 0);
  }
  return null;
}

/**
 * How popular a cluster is. Every distinct question counts once (another
 * person asked it), plus its engagement within its source, plus a bonus for
 * each extra source it turned up on: a question asked on three platforms is
 * more general than one asked thirty times on one.
 */
export function clusterPopularity(memberEngagement: number[], sourceCount: number): number {
  const asked = memberEngagement.reduce((sum, e) => sum + 1 + e, 0);
  return asked * (1 + 0.5 * Math.max(0, sourceCount - 1));
}
