/**
 * The ask endpoint — the one route that matters.
 *
 * Note how little happens here. The handler validates input, ensures a
 * conversation exists, calls the agent, and persists the exchange. Every
 * decision about *how* to answer lives in `@ilmi/core`, which is what lets the
 * eval harness measure answer quality without starting a web server.
 */

import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { and, eq } from "drizzle-orm";
import { AskRequest, type AskResponse } from "@ilmi/contracts";
import {
  ValidationError,
  ownedBy,
  ownerColumns,
  schema,
  type ConversationOwner,
  type Database,
} from "@ilmi/core";
import { currentUser } from "../middleware/auth.ts";
import type { AppEnv } from "../app.ts";

export const ask = new Hono<AppEnv>();

async function parseAskRequest(body: unknown) {
  const parsed = AskRequest.safeParse(body);
  if (!parsed.success) {
    throw new ValidationError("Invalid ask request", parsed.error.flatten());
  }
  return parsed.data;
}

/**
 * Find the conversation this question belongs to, or open one.
 *
 * Ownership is part of the lookup. A conversation id belonging to someone else
 * must not be writable, and must not be distinguishable from one that does not
 * exist.
 *
 * This comment used to sit above a query that matched on the id alone. The
 * consequence was not only that a stranger's question could be appended to
 * your thread: the history route scopes correctly, so after appending, the
 * attacker owned a message in your conversation and could read all of it
 * back. Taking `ConversationOwner` rather than a user id is what makes the
 * rule structural — there is no longer a way to call this without scoping.
 *
 * An unknown or unowned id opens a NEW conversation rather than failing. A
 * 404 here would confirm which ids exist, and the caller gets a usable answer
 * either way.
 */
export async function resolveConversation(
  db: Database,
  owner: ConversationOwner,
  request: { conversationId?: string | undefined; language: string },
  channel: string,
): Promise<string> {
  if (request.conversationId) {
    const [existing] = await db
      .select({ id: schema.conversations.id })
      .from(schema.conversations)
      .where(and(eq(schema.conversations.id, request.conversationId), ownedBy(owner)))
      .limit(1);
    if (existing) return existing.id;
  }

  const [created] = await db
    .insert(schema.conversations)
    .values({ channel, language: request.language, ...ownerColumns(owner) })
    .returning({ id: schema.conversations.id });

  if (!created) throw new Error("Failed to open conversation");
  return created.id;
}

/** Record the exchange. Citations are stored as given, not as references into
 *  the graph — the graph is regenerated as enrichment improves, and an answer
 *  must stay explainable exactly as it was delivered. */
export async function persist(
  db: Database,
  conversationId: string,
  question: string,
  response: AskResponse,
): Promise<void> {
  await db.insert(schema.messages).values([
    { conversationId, role: "user", content: question },
    {
      conversationId,
      role: "assistant",
      content: response.answer,
      // Stored on the assistant row because that is the row the cost belongs
      // to; the daily allowance sums these.
      inputTokens: response.usage.inputTokens,
      outputTokens: response.usage.outputTokens,
      citations: response.citations,
      traversal: response.traversal,
      trail: response.trail,
      sufficiency: response.sufficiency,
      mode: response.mode,
    },
  ]);

  await db
    .update(schema.conversations)
    .set({ updatedAt: new Date() })
    .where(eq(schema.conversations.id, conversationId));
}

/** POST /ask — answer in one response, for channels that cannot stream. */
ask.post("/ask", async (c) => {
  const request = await parseAskRequest(await c.req.json());
  const { agent, db } = c.get("container");
  const user = currentUser(c);

  const conversationId = await resolveConversation(
    db,
    { kind: "user", userId: user.id },
    request,
    "web",
  );
  const response = await agent.answer(request, conversationId);
  await persist(db, conversationId, request.question, response);

  return c.json(response);
});

/**
 * POST /ask/stream — answer incrementally over SSE.
 *
 * Citations arrive before the prose that depends on them, so source cards
 * render while the answer is still being written — a reader sees what the
 * answer is grounded in before they read the answer itself.
 */
ask.post("/ask/stream", async (c) => {
  const request = await parseAskRequest(await c.req.json());
  const { agent, db } = c.get("container");
  const user = currentUser(c);

  const conversationId = await resolveConversation(
    db,
    { kind: "user", userId: user.id },
    request,
    "web",
  );

  return streamSSE(c, async (stream) => {
    try {
      for await (const event of agent.answerStream(request, conversationId)) {
        await stream.writeSSE({ event: event.type, data: JSON.stringify(event) });

        // Persist on completion rather than per delta: a half-written answer
        // is not worth storing, and the terminal event carries the whole
        // response including its citations.
        if (event.type === "done") {
          await persist(db, conversationId, request.question, event.response);
        }
      }
    } catch (error) {
      // The response has already begun, so the error middleware cannot set a
      // status. Report in-band and let the client render it — otherwise a
      // mid-stream failure looks like an answer that stopped for no reason.
      const message = error instanceof Error ? error.message : "Stream failed";
      await stream.writeSSE({
        event: "error",
        data: JSON.stringify({ type: "error", message }),
      });
    }
  });
});
