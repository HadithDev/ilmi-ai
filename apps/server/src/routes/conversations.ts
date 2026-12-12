/**
 * Conversation history.
 *
 * The only genuinely irreplaceable data in the system — everything about the
 * corpus can be rebuilt by replaying the upstream feed, but what somebody
 * asked and what they were told cannot.
 */

import { Hono } from "hono";
import { and, asc, desc, eq } from "drizzle-orm";
import { NotFoundError, ownedBy, schema } from "@ilmi/core";
import { currentUser } from "../middleware/auth.ts";
import type { AppEnv } from "../app.ts";

export const conversations = new Hono<AppEnv>();

/** Recent conversations for the signed-in user. */
conversations.get("/conversations", async (c) => {
  const user = currentUser(c);
  const { db } = c.get("container");

  const rows = await db
    .select({
      id: schema.conversations.id,
      language: schema.conversations.language,
      createdAt: schema.conversations.createdAt,
      updatedAt: schema.conversations.updatedAt,
    })
    .from(schema.conversations)
    .where(ownedBy({ kind: "user", userId: user.id }))
    .orderBy(desc(schema.conversations.updatedAt))
    .limit(50);

  // The list needs a label, and the first question is a better one than
  // anything generated. Fetched per row rather than joined because the limit
  // is 50 and the query stays legible.
  const withTitles = await Promise.all(
    rows.map(async (row) => {
      const [first] = await db
        .select({ content: schema.messages.content })
        .from(schema.messages)
        .where(and(eq(schema.messages.conversationId, row.id), eq(schema.messages.role, "user")))
        .orderBy(asc(schema.messages.createdAt))
        .limit(1);
      return { ...row, title: first?.content ?? "Untitled" };
    }),
  );

  return c.json({ conversations: withTitles });
});

/** One conversation with its messages. */
conversations.get("/conversations/:id", async (c) => {
  const user = currentUser(c);
  const { db } = c.get("container");
  const id = c.req.param("id");

  // Ownership is part of the lookup, not a separate check afterwards — a
  // missing row and someone else's row are indistinguishable from outside,
  // which is what stops this being an enumeration oracle.
  const [conversation] = await db
    .select()
    .from(schema.conversations)
    .where(and(eq(schema.conversations.id, id), ownedBy({ kind: "user", userId: user.id })))
    .limit(1);

  if (!conversation) throw new NotFoundError("Conversation not found");

  const messages = await db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.conversationId, id))
    .orderBy(asc(schema.messages.createdAt));

  return c.json({ conversation, messages });
});

conversations.delete("/conversations/:id", async (c) => {
  const user = currentUser(c);
  const { db } = c.get("container");

  await db
    .delete(schema.conversations)
    .where(
      and(
        eq(schema.conversations.id, c.req.param("id")),
        ownedBy({ kind: "user", userId: user.id }),
      ),
    );

  return c.json({ ok: true });
});
