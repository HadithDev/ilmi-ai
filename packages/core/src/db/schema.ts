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
  bigint,
  bigserial,
  boolean,
  index,
  jsonb,
  pgTable,
  primaryKey,
  integer,
  real,
  serial,
  smallint,
  vector,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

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
    /**
     * Who owns this conversation on a channel that holds its own accounts.
     *
     * Namespaced per channel (`mt:<id>` for Muslim Tube), because the id
     * spaces of two channels can collide and a bare id would let one
     * channel's user inherit another's history.
     *
     * Deliberately NOT a foreign key to `users`: Ilmi has no account for
     * these people and must not grow one. The channel vouches for the
     * subject, and the subject is opaque here — see
     * [[adr-013-external-channel-subjects]].
     *
     * Exactly one of `userId` and `externalSubject` is set on any row with an
     * owner; both null is an anonymous web conversation.
     */
    externalSubject: text("external_subject"),
    language: varchar("language", { length: 2 }).notNull(),
    /** "concise" or "detailed", for channels that keep a per-conversation
     *  preference (Telegram's /detailed). Null is the request default. */
    depth: varchar("depth", { length: 16 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("conversations_user_idx").on(table.userId, table.createdAt),
    // Serves both the history list (subject, newest first) and the daily
    // ceiling count (subject, since midnight), which are the only two ways a
    // channel conversation is ever looked up.
    index("conversations_subject_idx").on(table.externalSubject, table.createdAt),
  ],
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
    /**
     * The steps the agent took for this answer, as they were streamed — the
     * route and the router's reason, the searches and what came back, the
     * judge's verdict, the models that served each step, the quotation
     * check. A snapshot for the same reason as `citations`: the trail must
     * reopen exactly as it ran. Null for answers from before adr-020.
     */
    trail: jsonb("trail"),


    /**
     * What this answer cost, as the provider reported it.
     *
     * Nullable, and null means "not recorded" rather than zero — rows written
     * before this existed, and any provider that reports no usage. The daily
     * allowance therefore treats null as nothing spent, which errs toward
     * letting someone ask rather than refusing them over a number we never
     * had.
     *
     * On the message rather than a counter table because the counter would be
     * a second source of truth that drifts, and because answering "why did
     * today cost that much" needs the individual answers, not a total.
     */
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),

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

/* ────────────────────────────────────────────────────────────────────────────
 * The corpus
 *
 * Narrations live here, not in the graph. The move is what lets the Neo4j
 * service be switched off: it was holding two unrelated jobs at once — the
 * landing zone for narrations arriving from upstream, and the vector index —
 * and neither is what a graph database is for.
 *
 * What a graph IS for is traversal, and the traversal retrieval actually needs
 * turns out to be one or two hops: other narrations in the same kitab, what
 * else a narrator transmitted, the verse a narration comments on. Those are
 * joins. Deep chain analysis — whether two isnads share a link, whether a
 * chain is sound end to end — is many hops and genuinely wants a graph, but it
 * is a research feature rather than a retrieval one, and Postgres has
 * recursive CTEs if it comes to that.
 *
 * This table is the SOURCE OF TRUTH. The vector index is derived from it and
 * disposable: Qdrant can be dropped and rebuilt from these rows without
 * re-ingesting from upstream and — crucially — without paying for enrichment
 * again, because the enrichment output is stored here too.
 * ────────────────────────────────────────────────────────────────────────── */

export const hadiths = pgTable(
  "hadiths",
  {
    /** Upstream's id. Stable across re-syncs, which is what makes replay work. */
    hadithId: text("hadith_id").primaryKey(),
    /** Synthesised as `collection + conventionalId`; upstream stores no such string. */
    reference: text("reference").notNull(),
    collection: text("collection").notNull(),
    /**
     * The kitab. Optional because upstream keeps it in different columns per
     * book — Nasai in `chapterName`, Bukhari behind `bookVolumeId` — and a
     * collection can arrive with no topical structure at all.
     */
    chapterName: text("chapter_name"),
    /**
     * `collection::chapterName`. Scoped by collection because "The Book Of
     * Fasting" exists in several and they are different kitabs with different
     * contents. This is the key kitab-sibling traversal joins on.
     */
    chapterKey: text("chapter_key"),
    chapterNumber: integer("chapter_number"),

    /**
     * ⚠️ Upstream's column DEFAULTS to 'sahih' and nothing writes it after
     * import, so an ungraded narration is indistinguishable from a graded one.
     * `gradeAssessed` carries that fact — a citation must be able to admit it.
     */
    grade: varchar("grade", { length: 32 }).notNull(),
    gradeAssessed: boolean("grade_assessed").notNull().default(false),

    /** The epistemic ladder. A hadith is `transmitted`; see adr-005. */
    rung: varchar("rung", { length: 24 }).notNull().default("transmitted"),
    /** `sovereign` or `fed`. Fed material may never be cited as evidence. */
    tier: varchar("tier", { length: 16 }).notNull().default("sovereign"),

    // ── Enrichment state ───────────────────────────────────────────────────
    // Here rather than alongside the vectors, deliberately. Enrichment is the
    // only genuinely expensive step — one model call per narration — so its
    // output must outlive whichever vector store is current. A store migration
    // then costs a re-embed, never a re-enrich.
    enrichmentVersion: varchar("enrichment_version", { length: 16 }),
    enrichmentModel: text("enrichment_model"),
    enrichedAt: timestamp("enriched_at", { withTimezone: true }),
    enrichmentPayload: jsonb("enrichment_payload"),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("hadiths_collection_idx").on(table.collection),
    // Kitab-sibling traversal: "what else did the compiler group with this?"
    index("hadiths_chapter_idx").on(table.chapterKey),
    // The enrichment worker's selection predicate.
    index("hadiths_enrichment_idx").on(table.enrichmentVersion),
  ],
);

/**
 * One row per narration per language.
 *
 * Normalised rather than `matn_ar`/`matn_en`/`matn_ur` columns, because
 * **ingestion is per translation, not per hadith**: each language is reviewed
 * independently upstream, so a narration fills in its languages over months
 * and a missing language is normal rather than an error. Columns would have
 * made that a table of mostly-nulls and made "which languages do we have?" a
 * query over column emptiness.
 */
export const hadithTranslations = pgTable(
  "hadith_translations",
  {
    hadithId: text("hadith_id")
      .notNull()
      .references(() => hadiths.hadithId, { onDelete: "cascade" }),
    language: varchar("language", { length: 8 }).notNull(),
    /** The narration text itself. */
    matn: text("matn").notNull(),
    /** The chain, where upstream separates it. Often absent. */
    isnad: text("isnad"),
    /**
     * Upstream's row version. The ingest path refuses an equal or lower
     * version, so a redelivery is not an update — which is what makes the
     * queue safely at-least-once.
     */
    version: integer("version").notNull().default(0),
    /**
     * `ai_checked` or `human_verified`, PER LANGUAGE. The English of a
     * narration can be human-verified while its Urdu is only machine-checked,
     * and an answer quoting the Urdu must not inherit the English's assurance.
     */
    verification: varchar("verification", { length: 16 }),
    signedOffBy: text("signed_off_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.hadithId, table.language] }),
    index("hadith_translations_language_idx").on(table.language),
  ],
);

/**
 * Narrators, and who transmitted what.
 *
 * 2,875 narrators and 34,153 transmission links are already scraped and have
 * never been loaded anywhere. The one-hop use — "what else did this narrator
 * transmit?" — is a join and belongs here. Multi-hop chain analysis is a later
 * question, and a recursive CTE or a reintroduced graph can answer it then.
 */
export const narrators = pgTable("narrators", {
  narratorId: text("narrator_id").primaryKey(),
  name: text("name"),
  nameEnglish: text("name_english"),
});

export const hadithNarrators = pgTable(
  "hadith_narrators",
  {
    hadithId: text("hadith_id")
      .notNull()
      .references(() => hadiths.hadithId, { onDelete: "cascade" }),
    narratorId: text("narrator_id")
      .notNull()
      .references(() => narrators.narratorId, { onDelete: "cascade" }),
    /** Position in the chain. Order is the whole meaning of an isnad. */
    position: integer("position").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.hadithId, table.narratorId, table.position] }),
    // "What else did this narrator transmit?" — the one-hop traversal.
    index("hadith_narrators_narrator_idx").on(table.narratorId),
  ],
);

/**
 * The question bank (adr-021): what Muslims ask on other platforms, grouped
 * into clusters of the same question and ranked. Other people's questions,
 * never sources — nothing in retrieval reads these, and no answer may cite
 * them. Rebuilt by re-running the harvest, so as disposable as the rest.
 */
export const askedQuestionClusters = pgTable(
  "asked_question_clusters",
  {
    id: serial("id").primaryKey(),
    /** 1 = most asked. Rewritten on every harvest. */
    rank: integer("rank").notNull(),
    /** The most engaged member's wording. */
    canonical: text("canonical").notNull(),
    languages: text("languages").array().notNull(),
    topics: text("topics").array().notNull().default(sql`'{}'::text[]`),
    size: integer("size").notNull(),
    sources: integer("sources").notNull(),
    popularity: real("popularity").notNull(),
    firstAsked: timestamp("first_asked", { withTimezone: true }),
    lastAsked: timestamp("last_asked", { withTimezone: true }),
  },
  (table) => [index("asked_question_clusters_rank_idx").on(table.rank)],
);

export const askedQuestions = pgTable(
  "asked_questions",
  {
    id: serial("id").primaryKey(),
    /** `stackexchange` or `huggingface:<dataset>`. */
    source: text("source").notNull(),
    sourceId: text("source_id").notNull(),
    url: text("url"),
    /** The question only. A copied answer is never stored. No author either. */
    question: text("question").notNull(),
    language: varchar("language", { length: 8 }).notNull(),
    topics: text("topics").array().notNull().default(sql`'{}'::text[]`),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    score: integer("score"),
    answers: integer("answers"),
    views: integer("views"),
    /** 0..1, percentile within its own source — sources are not comparable raw. */
    engagement: real("engagement").notNull().default(0),
    clusterId: integer("cluster_id").references(() => askedQuestionClusters.id, { onDelete: "set null" }),
    /** Cosine similarity to its cluster's leader. */
    similarity: real("similarity"),
    collectedAt: timestamp("collected_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("asked_questions_source_idx").on(table.source, table.sourceId),
    index("asked_questions_cluster_idx").on(table.clusterId),
  ],
);

export const questionHarvests = pgTable("question_harvests", {
  id: serial("id").primaryKey(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  report: jsonb("report"),
  error: text("error"),
});

/**
 * The tafsir corpus (adr-024, adr-026), owned here. Append-only: an import
 * never updates or deletes a section; a changed source file becomes a new
 * import and the edition's `currentImportId` moves to it. Read through the
 * `tafsir_current_sections` view. See domain/tafsir.md.
 */
export const tafsirEditions = pgTable("tafsir_editions", {
  /** `<source>:<source id>`, e.g. `qul:22`. */
  editionId: text("edition_id").primaryKey(),
  source: text("source").notNull(),
  sourceRef: text("source_ref").notNull(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  /** The mufassir. NULL until filled: QUL's data does not carry it. */
  author: text("author"),
  language: varchar("language", { length: 8 }).notNull(),
  languageName: text("language_name").notNull(),
  rung: varchar("rung", { length: 24 }).notNull().default("interpretation"),
  reviewState: varchar("review_state", { length: 16 }).notNull().default("imported"),
  /** `unconfirmed` | `cleared` | `refused`. Only `cleared` may reach a user. */
  licenceState: varchar("licence_state", { length: 16 }).notNull().default("unconfirmed"),
  currentImportId: integer("current_import_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** The import log: one row per attempt at one edition's file, failures included. */
export const tafsirImports = pgTable(
  "tafsir_imports",
  {
    id: serial("id").primaryKey(),
    editionId: text("edition_id")
      .notNull()
      .references(() => tafsirEditions.editionId),
    sourceUrl: text("source_url").notNull(),
    sourceFile: text("source_file").notNull(),
    sourceMd5: varchar("source_md5", { length: 32 }).notNull(),
    sourceBytes: integer("source_bytes").notNull(),
    sourceUpdatedOn: text("source_updated_on"),
    /** `running` | `complete` | `failed`. */
    status: varchar("status", { length: 16 }).notNull(),
    rowsInFile: integer("rows_in_file"),
    distinctAyahs: integer("distinct_ayahs"),
    duplicateRows: integer("duplicate_rows"),
    sections: integer("sections"),
    uncoveredAyahs: integer("uncovered_ayahs"),
    htmlChars: bigint("html_chars", { mode: "number" }),
    plainChars: bigint("plain_chars", { mode: "number" }),
    /** md5 of all section html in reading order; file and database must agree. */
    contentMd5: varchar("content_md5", { length: 32 }),
    anomalies: jsonb("anomalies"),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [index("tafsir_imports_edition_idx").on(table.editionId)],
);

export const tafsirSections = pgTable(
  "tafsir_sections",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    importId: integer("import_id")
      .notNull()
      .references(() => tafsirImports.id),
    editionId: text("edition_id")
      .notNull()
      .references(() => tafsirEditions.editionId),
    /** The first ayah of the passage (QUL's group_ayah_key). */
    ayahKey: text("ayah_key").notNull(),
    fromSurah: smallint("from_surah").notNull(),
    fromAyah: smallint("from_ayah").notNull(),
    toSurah: smallint("to_surah").notNull(),
    toAyah: smallint("to_ayah").notNull(),
    /** Every ayah this passage explains. */
    ayahKeys: text("ayah_keys").array().notNull(),
    /** As shipped. Never edited. */
    textHtml: text("text_html").notNull(),
    /** Derived from textHtml for models and search. */
    textPlain: text("text_plain").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("tafsir_sections_import_ayah_idx").on(table.importId, table.ayahKey),
    index("tafsir_sections_ayah_keys_idx").using("gin", table.ayahKeys),
    index("tafsir_sections_edition_idx").on(table.editionId, table.fromSurah, table.fromAyah),
  ],
);

export type User = typeof users.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Feedback = typeof feedback.$inferSelect;
export type Hadith = typeof hadiths.$inferSelect;
export type HadithTranslation = typeof hadithTranslations.$inferSelect;
export type Narrator = typeof narrators.$inferSelect;
