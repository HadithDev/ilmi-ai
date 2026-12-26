/**
 * Planning the search — deciding what to look for before looking (adr-028).
 *
 * The reader's sentence is a poor search. "Is there a hadith about being kind
 * to neighbours?" is mostly words that appear in no hadith, and the best known
 * narration on it is about inheritance and Gabriel. So a model that knows the
 * literature says how the sources would put it: phrasings to match by meaning,
 * and words to match exactly, in Arabic as well as English, because the Arabic
 * is the original and a translation may have chosen another word.
 *
 * What it writes is only ever used to SEARCH. It may be a misremembered hadith,
 * and that is harmless here: a wrong guess finds nothing, and nothing it wrote
 * reaches the writer or is shown as a text. That is why words are kept short.
 */

import { z } from "zod";
import type { Language } from "@ilmi/contracts";
import type { LlmClient } from "../llm/client.ts";
import type { TokenUsage } from "../llm/usage.ts";
import type { WordQuery } from "../retrieval/index.ts";
import type { Turn } from "./router.ts";

export interface SearchPlan {
  /** What a narration would have to say to answer this. Shown in the trail. */
  lookingFor: string;
  phrasings: string[];
  words: WordQuery[];
}

const MAX_PHRASINGS = 4;
const MAX_WORDS_PER_LANGUAGE = 3;
/** Longer than this is a sentence, and a sentence from memory is a quotation. */
const MAX_WORDS_EACH = 4;

const PlanOutput = z.object({
  looking_for: z.string().optional(),
  phrasings: z.array(z.string()),
  english_words: z.array(z.string()),
  arabic_words: z.array(z.string()),
  urdu_words: z.array(z.string()).optional(),
});

const list = { type: "array", items: { type: "string" } } as const;

export const SEARCH_FIELDS = { phrasings: list, english_words: list, arabic_words: list, urdu_words: list } as const;

const PLAN_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["looking_for", ...Object.keys(SEARCH_FIELDS)],
  properties: { looking_for: { type: "string" }, ...SEARCH_FIELDS },
} as const;

/** How to write searches, shared with the reader that asks for another round. */
export const SEARCH_FIELD_RULES = `
phrasings
  Two to four short English descriptions of what such a hadith is ABOUT, each
  from a different angle: the act, the situation, the reward or warning, a
  well-known narration on it. Use the vocabulary of a hadith or a chapter
  title, not the asker's. Never include "hadith", "Islam" or "is there".

english_words
  Up to three entries of one to three words that would literally appear in the
  English translation. All words of an entry must appear in one hadith, so
  keep each entry small and distinctive: "neighbor inherit", "forgetfully
  eats", not "being kind to neighbors".

arabic_words
  Up to three entries of one to three Arabic words that would literally appear
  in the Arabic text, without vowel marks: "الجار سيورثه", "نسي صائم".

urdu_words
  Up to two entries in Urdu script if the question is in Urdu, otherwise an
  empty list.
`.trim();

export const PLAN_SYSTEM = `
You plan searches of a library of hadith collections. You never answer the
question. You know the hadith literature well; use that knowledge to decide
what to search for, not to state anything.

Someone asking whether eating by mistake breaks a fast needs the narration on
forgetting while fasting. Someone asking about being kind to neighbours needs
the narrations on Gabriel urging good treatment of the neighbour until it
seemed the neighbour would inherit, on not harming the neighbour, and on
sharing food with them. Work out which narrations would settle THIS question,
then write searches that would find them.

If the message only makes sense with the conversation, plan for what it means
there. If the message needs no hadith at all, return empty lists.

looking_for
  One short sentence naming what a hadith must be about to answer this. Do not
  say what any hadith says or what the answer is.

${SEARCH_FIELD_RULES}
`.trim();

export async function planSearch(
  llm: LlmClient,
  question: string,
  language: Language,
  history: readonly Turn[],
  meter: { record: (u: TokenUsage) => void },
  onModel?: (model: string) => void,
): Promise<SearchPlan | null> {
  const context = history.length
    ? "Conversation so far:\n" +
      history.slice(-4).map((t) => `${t.role}: ${t.content.slice(0, 600)}`).join("\n") +
      "\n\n"
    : "";
  try {
    const reply = await llm.complete({
      job: "plan",
      system: PLAN_SYSTEM,
      messages: [{ role: "user", content: `${context}Message (${language}): ${question}` }],
      responseSchema: { name: "search_plan", schema: PLAN_JSON_SCHEMA as unknown as Record<string, unknown> },
      onUsage: meter.record,
      ...(onModel ? { onModel } : {}),
    });
    return parsePlan(reply);
  } catch {
    // The question itself is still searched, so a failed plan is a worse
    // search and not a failed answer.
    return null;
  }
}

/** Read a plan, or `null` if it is not one or asks for nothing. For tests too. */
export function parsePlan(reply: string): SearchPlan | null {
  const parsed = PlanOutput.safeParse(jsonIn(reply));
  if (!parsed.success) return null;
  const searches = searchesFrom(parsed.data);
  if (searches.phrasings.length === 0 && searches.words.length === 0) return null;
  return { lookingFor: (parsed.data.looking_for ?? "").trim().slice(0, 300), ...searches };
}

export function searchesFrom(data: {
  phrasings: string[];
  english_words: string[];
  arabic_words: string[];
  urdu_words?: string[] | undefined;
}): Pick<SearchPlan, "phrasings" | "words"> {
  const words = (language: Language, entries: readonly string[]): WordQuery[] =>
    unique(entries)
      .filter((w) => w.split(/\s+/).length <= MAX_WORDS_EACH)
      .slice(0, MAX_WORDS_PER_LANGUAGE)
      .map((w) => ({ language, words: w }));
  return {
    phrasings: unique(data.phrasings).slice(0, MAX_PHRASINGS),
    words: [
      ...words("en", data.english_words),
      ...words("ar", data.arabic_words),
      ...words("ur", data.urdu_words ?? []),
    ],
  };
}

/** The first JSON object in a reply, tolerating a code fence or stray prose. */
export function jsonIn(reply: string): unknown {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(reply.slice(start, end + 1));
  } catch {
    return null;
  }
}

function unique(values: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const v of values) {
    // Quotes and operators mean something to the word search; here they are
    // only ever decoration.
    const clean = v.replace(/["“”«»():|&!*-]/g, " ").replace(/\s+/g, " ").trim();
    if (clean && !seen.has(clean.toLowerCase())) seen.set(clean.toLowerCase(), clean);
  }
  return [...seen.values()];
}
