/**
 * The earlier turns of a conversation, for the agent.
 *
 * The caller has already resolved the conversation through `ownedBy`, so this
 * reads by id alone — it is never handed an id the asker does not own.
 */

import { asc, desc, eq } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { messages } from "../db/schema.ts";
import type { Turn } from "../agent/router.ts";

/** Most recent turns, oldest first. */
export async function recentTurns(db: Database, conversationId: string, limit = 6): Promise<Turn[]> {
  const rows = await db
    .select({ role: messages.role, content: messages.content })
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    // A question and its answer are inserted in one statement and share a
    // `created_at`, so the role breaks the tie: "assistant" sorts before
    // "user", which puts the answer first in this newest-first read and
    // after its question once reversed.
    .orderBy(desc(messages.createdAt), asc(messages.role))
    .limit(limit);

  return rows
    .reverse()
    .filter((r): r is Turn => r.role === "user" || r.role === "assistant");
}
