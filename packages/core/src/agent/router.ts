/**
 * The router — deciding whether a message needs evidence before searching.
 *
 * Every message used to be embedded, searched, judged and written by the
 * largest model. "What can you help me with?" cost three model calls and a
 * vector search to produce a paragraph that cites nothing, and on 2026-12-12
 * it was the message that failed when credit ran low. See
 * `.claude/kb/decisions/adr-017-route-before-retrieving.md`.
 *
 * One cheap call, structured output, three outcomes:
 *
 *   chat      small talk, or a question about Ilmi itself
 *   general   needs no religious evidence; answered unsourced and labelled
 *   evidence  everything else — searched, judged, cited
 *
 * ── Why it fails toward `evidence` ──────────────────────────────────────────
 * The two mistakes are not symmetric. Sending "thanks" to search costs a few
 * seconds and some tokens, and the answer says nothing was found. Sending a
 * question about prayer to `general` produces an unsourced answer about
 * prayer — exactly what Ilmi exists not to do. So an error, an unparseable
 * reply or an unknown route all become `evidence`, and the router's prompt
 * says to choose `evidence` whenever it is unsure.
 */

import { z } from "zod";
import type { AnswerDepth, AnswerRoute } from "@ilmi/contracts";
import type { LlmClient } from "../llm/client.ts";
import type { TokenUsage } from "../llm/usage.ts";

/** A previous turn, as the router and the writer see it. */
export interface Turn {
  role: "user" | "assistant";
  content: string;
}

export interface RouteDecision {
  route: AnswerRoute;
  /** Set when the message itself asks for a length ("in detail", "briefly"). */
  depth: AnswerDepth | null;
  /** The question made self-contained using the conversation, so a
   *  follow-up like "and for women?" can be searched on its own. */
  standalone: string;
  /** Up to three search phrasings in the vocabulary the sources use. */
  queries: string[];
  /** The router's own one-sentence reason for the route, shown in the work
   *  trail. Empty when the model gave none. */
  reason: string;
  /** True when no usable decision came back and `evidence` was assumed. The
   *  trail says so rather than presenting a default as a judgement. */
  fellBack: boolean;
}

const RouterOutput = z.object({
  route: z.enum(["chat", "general", "evidence"]),
  depth: z.enum(["concise", "detailed", "as_asked"]),
  standalone: z.string(),
  queries: z.array(z.string()),
  // Optional on read so a provider that drops it still yields a decision.
  reason: z.string().optional(),
});

/**
 * Hand-written rather than derived: strict structured output wants every
 * property required and no extras, and this is four fields.
 */
const ROUTER_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["route", "depth", "standalone", "queries", "reason"],
  properties: {
    route: { type: "string", enum: ["chat", "general", "evidence"] },
    depth: { type: "string", enum: ["concise", "detailed", "as_asked"] },
    standalone: { type: "string" },
    queries: { type: "array", items: { type: "string" } },
    reason: { type: "string" },
  },
} as const;

/** How many earlier turns the router reads. Enough to resolve "it" and "that". */
const ROUTER_HISTORY_TURNS = 4;
/** Each earlier turn is cut to this many characters for the router. */
const ROUTER_TURN_CHARS = 600;
const MAX_QUERIES = 3;

export const ROUTER_SYSTEM = `
You route messages sent to Ilmi, an assistant that answers questions from a
library of verified hadith collections. You never answer the message.

Choose exactly one route:

chat
  Greetings, thanks, small talk, and questions about Ilmi itself: what it can
  do, which books it holds, how to use it, who made it, how to ask.

general
  Questions that need NO religious evidence: everyday or non-religious
  knowledge, help wording a question, or what a technical term of hadith
  study means in general (isnad, matn, sahih as a category). Nothing about
  what Islam teaches, permits, forbids or requires.

evidence
  Everything else. Anything about belief, worship, prayer, fasting, zakat,
  hajj, halal and haram, marriage, family, dealings, manners, the Prophet
  (peace be upon him), the companions, the Qur'an, what a hadith says, or a
  personal situation where someone wants religious guidance — even when it is
  phrased simply, and even when you think you know the answer.

If you are unsure between routes, choose evidence.

depth
  "detailed" if the message asks for detail, explanation at length, all the
  evidence or every view; "concise" if it asks to be brief; otherwise
  "as_asked".

standalone
  The message rewritten so it makes sense without the conversation, in the
  language it was written in. If it already does, repeat it unchanged.

queries
  For evidence only, one to three short search phrasings in English that name
  what a relevant hadith would talk about, in the vocabulary a hadith or its
  chapter title would use rather than the asker's. Someone asking whether
  eating by mistake breaks a fast is asking about forgetfulness while fasting.
  Include the Arabic term in Latin letters where there is one (wudu, niyyah,
  riba). For chat and general, an empty list.

reason
  One short sentence in plain English saying why you chose this route, as the
  reader will see it in the list of what Ilmi did ("This asks what the hadith
  say about missed fasts, so it needs the sources."). Describe the message;
  never answer it, and never state what Islam teaches.
`.trim();

export async function route(
  llm: LlmClient,
  question: string,
  history: readonly Turn[],
  meter: { record: (u: TokenUsage) => void },
  onModel?: (model: string) => void,
): Promise<RouteDecision> {
  const fallback: RouteDecision = {
    route: "evidence",
    depth: null,
    standalone: question,
    queries: [],
    reason: "",
    fellBack: true,
  };

  try {
    const recent = history.slice(-ROUTER_HISTORY_TURNS);
    const context = recent.length
      ? "Conversation so far:\n" +
        recent.map((t) => `${t.role}: ${clip(t.content, ROUTER_TURN_CHARS)}`).join("\n") +
        "\n\n"
      : "";

    const reply = await llm.complete({
      job: "route",
      system: ROUTER_SYSTEM,
      messages: [{ role: "user", content: `${context}Message: ${question}` }],
      responseSchema: { name: "route", schema: ROUTER_JSON_SCHEMA as unknown as Record<string, unknown> },
      onUsage: meter.record,
      ...(onModel ? { onModel } : {}),
    });

    return parseDecision(reply, question) ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * Read the router's reply, or `null` if it is not a decision.
 *
 * Exported for tests. Tolerates a reply wrapped in prose or a code fence,
 * because structured output is enforced by the provider and a provider that
 * ignores the schema should degrade to `evidence`, not to an exception.
 */
export function parseDecision(reply: string, question: string): RouteDecision | null {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) return null;

  let json: unknown;
  try {
    json = JSON.parse(reply.slice(start, end + 1));
  } catch {
    return null;
  }
  const parsed = RouterOutput.safeParse(json);
  if (!parsed.success) return null;

  const { route, depth, standalone, queries, reason } = parsed.data;
  const cleaned = [...new Set(queries.map((q) => q.trim()).filter(Boolean))].slice(0, MAX_QUERIES);

  return {
    route,
    depth: depth === "as_asked" ? null : depth,
    standalone: standalone.trim() || question,
    // A chat or general route never searches, so phrasings for it are noise.
    queries: route === "evidence" ? cleaned : [],
    reason: (reason ?? "").trim().slice(0, 300),
    fellBack: false,
  };
}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}
