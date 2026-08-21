/**
 * Postgres schema — operational data only.
 *
 * ┌─ What does NOT live here ──────────────────────────────────────────────┐
 * │ Hadith data. Not one row of it. The corpus lives in Neo4j, derived     │
 * │ from the upstream feed and rebuildable by replaying it.                │
 * │                                                                        │
 * │ Ingestion state — which version of which translation has been applied  │
 * │ — also does not live here. It belongs *with* the graph, because a      │
 * │ rebuilt graph must not find a ledger in another database claiming      │
 * │ everything was already ingested.                                       │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * What lives here is what the platform learns from being used: conversations,
 * the evidence behind each answer, and feedback. This is the only genuinely
 * irreplaceable data in the system, and the only reason it needs backups.
 */

import { index, jsonb, pgTable, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";

/* ────────────────────────────────────────────────────────────────────────────
 * Conversations
 * ────────────────────────────────────────────────────────────────────────── */

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Which surface the question came from. Answers are identical across
     *  channels; this exists to compare how each is actually used. */
    channel: varchar("channel", { length: 32 }).notNull(),
    /** Null for anonymous web sessions — asking a religious question without
     *  an account is a legitimate and probably common case. */
    userId: uuid("user_id"),
    language: varchar("language", { length: 2 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("conversations_user_idx").on(table.userId, table.createdAt)],
);

/* ────────────────────────────────────────────────────────────────────────────
 * Messages
 * ────────────────────────────────────────────────────────────────────────── */

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: varchar("role", { length: 16 }).notNull(), // "user" | "assistant"
    content: text("content").notNull(),

    /**
     * The answer's supporting evidence and the path retrieval took, stored as
     * given at the time.
     *
     * Deliberately a snapshot rather than a set of foreign keys into the
     * graph. The graph is regenerated as enrichment improves, and an answer
     * must remain explainable exactly as it was delivered — otherwise
     * investigating a complaint from three months ago shows evidence the user
     * was never actually given.
     */
    citations: jsonb("citations"),
    traversal: jsonb("traversal"),
    sufficiency: varchar("sufficiency", { length: 16 }),
    mode: varchar("mode", { length: 16 }),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("messages_conversation_idx").on(table.conversationId, table.createdAt)],
);

/* ────────────────────────────────────────────────────────────────────────────
 * Feedback
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * What users tell us about answers.
 *
 * The most valuable table in this database. In a grounded system the failure
 * mode that matters is not a crash — it is a confident, well-cited, wrong
 * answer, which looks exactly like a right one. Reports are the only signal
 * that distinguishes them, and each one is a candidate gold-set entry.
 */
export const feedback = pgTable(
  "feedback",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    /** `inaccurate` and `missing_evidence` are the ones worth paging on. */
    kind: varchar("kind", { length: 32 }).notNull(),
    comment: text("comment"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("feedback_kind_idx").on(table.kind, table.createdAt)],
);

export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Feedback = typeof feedback.$inferSelect;
