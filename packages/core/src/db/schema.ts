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

import {
  boolean,
  index,
  jsonb,
  pgTable,
  vector,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

/* ────────────────────────────────────────────────────────────────────────────
 * Accounts
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * A person who can sign in.
 *
 * Deliberately minimal. Asking a religious question is a private act, so the
 * system collects an identifier and nothing else — no profile, no analytics
 * identity, no third-party linkage.
 */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: varchar("email", { length: 320 }).notNull(),
    /** Argon2id, produced by Bun.password. Never a plain hash. */
    passwordHash: text("password_hash").notNull(),
    displayName: varchar("display_name", { length: 120 }),
    /** Preferred answer language. A hint, overridable per question. */
    language: varchar("language", { length: 2 }).notNull().default("en"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Lower-cased at the application boundary, so uniqueness here is genuine
    // rather than defeated by capitalisation.
    uniqueIndex("users_email_idx").on(table.email),
  ],
);

/**
 * An active sign-in.
 *
 * Opaque server-side sessions rather than self-contained tokens: a session can
 * be revoked the moment it needs to be, which a stateless JWT cannot do
 * without building the revocation list this table already is.
 *
 * Only the hash of the token is stored. A leaked database therefore does not
 * hand over usable sessions.
 */
export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("sessions_token_idx").on(table.tokenHash),
    index("sessions_user_idx").on(table.userId),
  ],
);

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

/**
 * Hadith vectors.
 *
 * Postgres rather than Neo4j, and the reason is capacity rather than taste.
 * Each vector is 1,024 floats — 4 KB — and `ilmi-neo4j` runs with a 1 GB page
 * cache against a 2 GB heap. Sahih Bukhari alone is ~208,000 vectors before
 * HNSW overhead, so the graph breaks at ONE collection, not at six.
 *
 * This table holds only what similarity search needs. The narration itself,
 * its grade, tier, rung, kitab and narrators stay in the graph — a vector
 * store answers "what is similar", the graph answers "what is this and may it
 * be cited", and `hadithId` is the join between them. It is deliberately not a
 * foreign key: the graph is the other side, and a dangling id is handled by
 * the retriever's hydrate step, which already drops ids it cannot resolve.
 *
 * ⚠️ `CREATE EXTENSION vector` needs rds_superuser and is therefore NOT in a
 * migration — see 0002. The migration assumes the extension exists and fails
 * loudly if it does not, which is the right failure: a silent fallback would
 * mean a corpus indexed by nothing.
 */
export const hadithEmbeddings = pgTable(
  "hadith_embeddings",
  {
    /**
     * Deterministic, matching the key the graph store used:
     * `hadithId:kind:language:hash(text)`. Re-embedding the same text updates
     * in place instead of adding a second row — a narration has several
     * `question` vectors distinguished by nothing but their text.
     */
    embeddingId: text("embedding_id").primaryKey(),
    hadithId: text("hadith_id").notNull(),
    /** matn · question · scenario · summary. */
    kind: varchar("kind", { length: 16 }).notNull(),
    language: varchar("language", { length: 8 }).notNull(),
    /** The text that produced the vector, shown to explain why a hit matched. */
    text: text("text").notNull(),
    /**
     * 1,024 dimensions, fixed. A store holding two widths makes cosine
     * distance meaningless with nothing failing, so the width is in the type.
     */
    vector: vector("vector", { dimensions: 1024 }).notNull(),
    /** Recorded so a store holding two models is detectable rather than wrong. */
    model: text("model").notNull(),
    enrichmentVersion: varchar("enrichment_version", { length: 16 }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Clearing a narration's vectors before re-deriving them is the hot path
    // for re-enrichment.
    index("hadith_embeddings_hadith_idx").on(table.hadithId),
    // The HNSW indexes are PARTIAL, one per kind — see 0002. Drizzle cannot
    // express a partial index with an operator class, so they live in the
    // migration rather than here. Do not add a whole-table HNSW index: it
    // would be chosen over the partial ones and reintroduce the filtering
    // problem they exist to avoid.
  ],
);

export type User = typeof users.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Feedback = typeof feedback.$inferSelect;
export type HadithEmbedding = typeof hadithEmbeddings.$inferSelect;
