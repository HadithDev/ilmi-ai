/**
 * Gathering evidence — search, read each hadith, look again (adr-028).
 *
 *   search    everything planned, at once, ranked against the question
 *   read      a model reads each candidate and says which ones answer
 *   again     if something is missing, it says what to search for next
 *
 * Only narrations it accepted reach the writer. Before this, the five nearest
 * went to the writer whatever they said, and the judge could only describe
 * the set: one stray narration in five was cited beside the rest.
 *
 * Bounded: one more round for a concise answer, `maxRounds` for a detailed
 * one. If those have not found it, the library usually does not have it, and
 * saying so is a correct answer.
 */

import { z } from "zod";
import type { AnswerDepth, Language, Sufficiency, TraversalStep } from "@ilmi/contracts";
import type { LlmClient } from "../llm/client.ts";
import type { TokenUsage } from "../llm/usage.ts";
import { referencesIn, type Library, type RetrievedHadith } from "../retrieval/index.ts";
import { SEARCH_FIELDS, SEARCH_FIELD_RULES, jsonIn, searchesFrom, type SearchPlan } from "./search-plan.ts";
import type { Trail } from "./trail.ts";

export interface Evidence {
  /** Accepted narrations, strongest first. Empty when nothing answers. */
  hadiths: RetrievedHadith[];
  sufficiency: Sufficiency;
  traversal: TraversalStep[];
}

export interface GatherRequest {
  question: string;
  language: Language;
  depth: AnswerDepth;
  plan: SearchPlan | null;
  /** Most narrations the writer may be given. */
  limit: number;
  /** Rounds after the first. */
  maxRounds: number;
}

/** Narrations read per round. More than are used, because reading is what
 *  separates "same subject" from "answers it" and ranking cannot. */
export const READ_PER_ROUND: Record<AnswerDepth, number> = { concise: 12, detailed: 20 };

/** Enough for all but the longest narrations; the writer gets the full text. */
const READ_CHARS = 1_500;

/** With fewer direct answers than this, related narrations are kept too. */
const ENOUGH_DIRECT = 2;

export async function gatherEvidence(
  deps: { llm: LlmClient; library: Library; meter: { record: (u: TokenUsage) => void }; trail: Trail },
  request: GatherRequest,
): Promise<Evidence> {
  const { question, language, depth, limit } = request;
  const direct: RetrievedHadith[] = [];
  const related: RetrievedHadith[] = [];
  const read = new Set<string>();
  const traversal: TraversalStep[] = [];
  let sufficiency: Sufficiency = "none";

  // The question itself is always one of the searches: narrations were indexed
  // under questions people might ask, so some match it almost word for word.
  let searches: Pick<SearchPlan, "phrasings" | "words"> = {
    phrasings: [question, ...(request.plan?.phrasings ?? [])],
    words: request.plan?.words ?? [],
  };
  const tried = new Set<string>();

  for (let round = 0; round <= request.maxRounds; round += 1) {
    const again = round > 0;
    const searching = deps.trail.start(
      again ? "expand" : "search",
      again ? "Looking again for what is missing" : "Looking through the hadith library",
      describeSearches(searches),
    );
    let found;
    try {
      found = await deps.library.search({
        question,
        language,
        ...searches,
        ...(again ? { beside: direct.map((h) => h.hadithId) } : { references: referencesIn(question) }),
        exclude: [...read],
        limit: READ_PER_ROUND[depth],
      });
    } catch (error) {
      searching.fail("Could not open the hadith library");
      // A failed second look leaves the first one standing.
      if (again) break;
      throw error;
    }
    for (const p of searches.phrasings) tried.add(p.toLowerCase());
    for (const w of searches.words) tried.add(w.words.toLowerCase());
    traversal.push(
      ...searches.phrasings.filter((p) => p !== question).map((p) => ({
        from: question, edge: `search:${p}`, to: "phrasing", status: "verified" as const,
      })),
    );
    searching.done(
      found.hadiths.length === 0
        ? again ? "No others found" : "No matching hadith in our library"
        : `Compared ${found.considered} hadith and picked the ${found.hadiths.length} closest`,
      describeSearches(searches),
    );
    if (found.hadiths.length === 0) break;

    const reading = deps.trail.start(
      "judge",
      found.hadiths.length === 1 ? "Reading it against your question" : `Reading all ${found.hadiths.length} against your question`,
    );
    const verdict = await readAgainst(deps, { question, held: direct, candidates: found.hadiths }, (m) => reading.model(m));
    for (const h of found.hadiths) read.add(h.hadithId);

    if (!verdict) {
      reading.fail("Could not check each one, so treating this as a partial answer");
      // Unchecked narrations are used only when there is nothing better, and
      // never called a full answer.
      if (direct.length === 0) related.push(...found.hadiths.slice(0, limit));
      if (sufficiency === "none") sufficiency = "partial";
      break;
    }
    const alreadyHeld = direct.length + related.length > 0;
    direct.push(...verdict.direct);
    related.push(...verdict.related);
    // A later round's "none" is about the new ones only. Taking it as the
    // whole answer's verdict threw away ten accepted hadith on the virtue of
    // Friday prayer and told the reader we had nothing (2026-12-26).
    sufficiency =
      verdict.sufficiency === "none" && (alreadyHeld || verdict.direct.length > 0)
        ? "partial"
        : verdict.sufficiency;
    if (direct.length === 0 && sufficiency === "sufficient") sufficiency = "partial";
    if (direct.length === 0 && related.length === 0) sufficiency = "none";

    reading.done(
      verdict.direct.length === 0
        ? again ? "None of the new ones answer it" : "None of these answer it directly"
        : `${verdict.direct.length} of ${found.hadiths.length} answer your question`,
      [verdict.reason, ...verdict.direct.map(describeHit)],
    );

    if (sufficiency === "sufficient") break;
    const next = {
      phrasings: verdict.next.phrasings.filter((p) => !tried.has(p.toLowerCase())),
      words: verdict.next.words.filter((w) => !tried.has(w.words.toLowerCase())),
    };
    if (next.phrasings.length === 0 && next.words.length === 0) break;
    searches = next;
  }

  // Related narrations fill in only when direct ones are few, or when the
  // reader asked for the wider picture. Padding a sure answer weakens it.
  const kept = direct.length >= ENOUGH_DIRECT && depth === "concise" ? direct : [...direct, ...related];
  const hadiths = sufficiency === "none" ? [] : kept.slice(0, limit);
  return { hadiths, sufficiency: hadiths.length === 0 ? "none" : sufficiency, traversal };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Reading each narration
 * ────────────────────────────────────────────────────────────────────────── */

const ReadOutput = z.object({
  direct: z.array(z.number()),
  related: z.array(z.number()),
  verdict: z.enum(["sufficient", "partial", "none"]),
  reason: z.string(),
  phrasings: z.array(z.string()),
  english_words: z.array(z.string()),
  arabic_words: z.array(z.string()),
  urdu_words: z.array(z.string()).optional(),
});

const numbers = { type: "array", items: { type: "integer" } } as const;
const READ_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["direct", "related", "verdict", "reason", ...Object.keys(SEARCH_FIELDS)],
  properties: {
    direct: numbers,
    related: numbers,
    verdict: { type: "string", enum: ["sufficient", "partial", "none"] },
    reason: { type: "string" },
    ...SEARCH_FIELDS,
  },
} as const;

export const READ_SYSTEM = `
You check which hadith answer a question. You never answer it yourself, and
you judge only from the texts in front of you.

direct
  The numbers of the hadith whose own words address what was asked, the
  strongest first. Being on the same subject is not enough. One about breaking
  a fast deliberately does not address an accident. One that mentions a
  neighbour in passing does not address how to treat neighbours. A chain of
  names with no text addresses nothing.

related
  The numbers of the hadith that do not answer it but that a careful person
  answering would still want to mention. Leave out everything else.

verdict
  "sufficient"  the direct ones, with any already accepted, answer what was
                asked, including every part of it
  "partial"     they leave some of it open
  "none"        nothing here addresses it

reason
  One short sentence for the person who asked: what the accepted hadith are
  about, or what is still missing. Never state a ruling, and do not use the
  numbers.

If the verdict is not "sufficient", say what to search for next, aimed at
what is missing and different from what was already tried. If it is
"sufficient", return empty lists.

${SEARCH_FIELD_RULES}
`.trim();

interface Reading {
  direct: RetrievedHadith[];
  related: RetrievedHadith[];
  sufficiency: Sufficiency;
  reason: string;
  next: Pick<SearchPlan, "phrasings" | "words">;
}

async function readAgainst(
  deps: { llm: LlmClient; meter: { record: (u: TokenUsage) => void } },
  input: { question: string; held: readonly RetrievedHadith[]; candidates: readonly RetrievedHadith[] },
  onModel: (model: string) => void,
): Promise<Reading | null> {
  const { question, held, candidates } = input;
  try {
    const reply = await deps.llm.complete({
      job: "reflection",
      system: READ_SYSTEM,
      messages: [{
        role: "user",
        content: [
          `Question: ${question}`,
          held.length > 0 ? `Already accepted:\n${held.map((h) => `- ${clip(readable(h), 300)}`).join("\n")}` : "",
          `Hadith to check:\n${candidates.map((h, i) => `[${i + 1}] ${h.reference}\n${clip(readable(h), READ_CHARS)}`).join("\n\n")}`,
        ].filter(Boolean).join("\n\n"),
      }],
      responseSchema: { name: "reading", schema: READ_JSON_SCHEMA as unknown as Record<string, unknown> },
      onUsage: deps.meter.record,
      onModel,
    });
    return parseReading(reply, candidates);
  } catch {
    return null;
  }
}

/** Read the verdict back onto the candidates. Exported for tests. */
export function parseReading(reply: string, candidates: readonly RetrievedHadith[]): Reading | null {
  const parsed = ReadOutput.safeParse(jsonIn(reply));
  if (!parsed.success) return null;
  // A number outside the list names nothing. It is dropped, never guessed at.
  const pick = (ns: readonly number[]) =>
    [...new Set(ns)].flatMap((n) => (Number.isInteger(n) && candidates[n - 1] ? [candidates[n - 1]!] : []));
  const direct = pick(parsed.data.direct);
  return {
    direct,
    related: pick(parsed.data.related).filter((h) => !direct.includes(h)),
    sufficiency: parsed.data.verdict,
    reason: parsed.data.reason.trim().slice(0, 300),
    next: searchesFrom(parsed.data),
  };
}

/** English first: it is the language these models read most reliably, and all
 *  three are translations of one narration. */
function readable(h: RetrievedHadith): string {
  return h.text.en ?? h.text.ar ?? h.text.ur ?? "";
}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** A hit as the reader would look it up. */
function describeHit(h: RetrievedHadith): string {
  return h.chapterName ? `${h.reference} (${h.chapterName})` : h.reference;
}

function describeSearches(s: Pick<SearchPlan, "phrasings" | "words">): string[] {
  return [
    s.phrasings.length > 0 ? `By meaning: ${s.phrasings.map((p) => `“${p}”`).join(", ")}` : "",
    s.words.length > 0 ? `By word: ${s.words.map((w) => w.words).join(", ")}` : "",
  ];
}
