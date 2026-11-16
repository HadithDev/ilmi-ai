/**
 * Read-only extraction from the Hadith Translation database.
 *
 * ┌─ What this is, and what it is NOT ─────────────────────────────────────┐
 * │ This is a BOOTSTRAP path: it reads upstream directly, builds           │
 * │ contract-valid events, and lets the graph be built today.              │
 * │                                                                       │
 * │ It is NOT the production producer. That is upstream's transactional    │
 * │ outbox (`publication/`), which owns dedupe keys, per-destination       │
 * │ payload versions, a dispatch ledger and retraction triggers — none of  │
 * │ which can be reconstructed from outside that transaction. Use this to  │
 * │ seed and to verify; use the outbox to stay in sync.                    │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * Every statement here is a SELECT. The connection is opened read-only and the
 * upstream database is someone else's source of truth: this system is a
 * read-only consumer, and a bootstrap tool that could write would be the
 * easiest way to violate that by accident.
 */

import {
  InboundEvent,
  type Language,
  type TafsirPublished,
  type TranslationSignedOff,
  type VerseHadithLinked,
  type VersePublished,
} from "@ilmi/contracts";
import postgres from "postgres";
import { resolveLanguage } from "./language.ts";

export interface UpstreamConfig {
  url: string;
  /** Rows fetched per round trip. Bounded so a backfill streams rather than loads. */
  batchSize?: number;
}

export type Sql = ReturnType<typeof postgres>;

/**
 * Open a read-only connection to upstream.
 *
 * `default_transaction_read_only` is set on the session rather than trusted to
 * discipline. The guarantee should not depend on every future query in this
 * file being careful.
 */
export function connectUpstream(config: UpstreamConfig): Sql {
  const loopback = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(config.url);

  return postgres(config.url, {
    max: 4,
    connection: { default_transaction_read_only: true, application_name: "ilmi-bootstrap" },
    /**
     * TLS, with hostname verification dropped for a tunnelled connection only.
     *
     * The upstream RDS instance refuses unencrypted connections outright
     * (`no pg_hba.conf entry ... no encryption`), so TLS is not optional. But
     * it is normally reached through an SSH tunnel on localhost, and the
     * certificate names the RDS endpoint, not localhost — so verification
     * cannot succeed and `require` is the honest setting.
     *
     * That is sound here and only here: the tunnel is itself an authenticated
     * encrypted channel to a host inside the VPC, so TLS is defence in depth
     * rather than the only protection. A non-loopback host gets full
     * verification, because there the certificate is all there is.
     */
    ssl: loopback ? "require" : true,
    onnotice: () => {},
  });
}

/* ────────────────────────────────────────────────────────────────────────────
 * The publishable predicate
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * What is fit to send, at a given verification floor.
 *
 * ┌─ This used to require a human sign-off, and that was wrong ────────────┐
 * │ The gate agreed for this system is upstream's terminal `PROCESSED`     │
 * │ stage — what its own UI calls "Verified" — with the human sign-off     │
 * │ carried per event in `provenance.verification` rather than acting as   │
 * │ the gate. The seeder kept the stricter predicate, so it silently        │
 * │ disagreed with `publication/ilmiSync.js`.                             │
 * │                                                                       │
 * │ Found by using it: asking for 75 Sahih Muslim translations returned 2. │
 * │ Muslim has 19,862 at PROCESSED and ZERO human sign-offs, so the strict │
 * │ gate excluded essentially the whole collection — and reported "read 2" │
 * │ rather than an error, which is the shape of problem worth hunting.     │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * `IS DISTINCT FROM` rather than `= false` because both flags are nullable
 * upstream — `= false` silently drops legacy rows.
 */
const VERIFICATION_FLOORS = {
  /** Reached the terminal stage. The agreed gate. */
  processed: `t.stage = 'PROCESSED'`,
  /** Additionally signed off by a named person. A strict subset. */
  human_signed: `t.stage = 'PROCESSED'
    AND t."verifiedCheckedAt" IS NOT NULL
    AND COALESCE(t."verifiedCheckedByName", '') <> ''`,
} as const;

export type VerificationFloor = keyof typeof VERIFICATION_FLOORS;

export const DEFAULT_FLOOR: VerificationFloor = "processed";

const publishableSql = (floor: VerificationFloor = DEFAULT_FLOOR) => `
  ${VERIFICATION_FLOORS[floor]}
  AND t."isActive"  IS DISTINCT FROM false
  AND t."isDeleted" IS DISTINCT FROM true
  AND h."isDeleted" IS DISTINCT FROM true
`;

const PUBLISHABLE = publishableSql(DEFAULT_FLOOR);

/** How many translations are publishable right now. */
export async function countPublishable(sql: Sql): Promise<number> {
  const rows = await sql.unsafe<{ n: string }[]>(`
    SELECT count(*)::text AS n
    FROM "Hadithtranslations" t JOIN "Hadiths" h ON h.id = t."hadithId"
    WHERE ${PUBLISHABLE}
  `);
  return Number(rows[0]?.n ?? 0);
}

/**
 * Books whose grade column was actually derived from a source grading.
 *
 * Upstream's importer writes `zaeef` deliberately and `sahih` as a pure
 * else-branch, so a book containing at least one `zaeef` had a grading column
 * in its source and a book containing none did not. That inference is the only
 * grade signal available, and it is how `gradeAssessed` is computed.
 *
 * Measured 2026-11-08: neither publishable book qualifies, so every event
 * currently carries `gradeAssessed: false` — honestly reporting that the
 * authenticity gate rests on a default.
 */
export async function loadGradeAssessedBooks(sql: Sql): Promise<Set<string>> {
  const rows = await sql<{ name: string }[]>`
    SELECT DISTINCT b.name
    FROM "Hadiths" h JOIN "Hadithbooks" b ON b.id = h."hadithbookId"
    WHERE h.status = 'zaeef'
  `;
  return new Set(rows.map((r) => r.name));
}

/* ────────────────────────────────────────────────────────────────────────────
 * Hadith
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * The kitab a narration belongs to, from whichever column holds it.
 *
 * This COALESCE is the fix for the defect that would otherwise cost the whole
 * Bukhari corpus its topical structure. Measured 2026-11-08:
 *
 *   Sunan Nasai     chapterName 5,181/5,181   bookVolumeId     0
 *   Sahih Bukhari   chapterName     0/2,526   bookVolumeId 2,526/2,526
 *
 * Upstream's event builder selects `h."chapterName"` alone, so every Bukhari
 * event ships with no chapter at all — and because the field is optional,
 * nothing complains. `source` records which column answered so the two can be
 * told apart downstream.
 */
const CHAPTER_SQL = `
  COALESCE(h."chapterName", bv."volumeName")  AS "chapterName",
  bv."volumeNameArabic"                       AS "chapterNameArabic",
  bv."volumeNumber"                           AS "chapterNumber",
  CASE
    WHEN h."chapterName" IS NOT NULL THEN 'chapterName'
    WHEN bv."volumeName" IS NOT NULL THEN 'bookVolume'
  END                                         AS "chapterSource"
`;

interface TranslationRow {
  translationId: string;
  hadithId: string;
  rawLanguage: string | null;
  version: number;
  text: string | null;
  stage: string;
  signedOffAt: Date | null;
  signedOffBy: string | null;
  grade: string;
  conventionalId: string | null;
  collection: string;
  chapterName: string | null;
  chapterNameArabic: string | null;
  chapterNumber: number | null;
  chapterSource: "chapterName" | "bookVolume" | null;
}

/**
 * Stream publishable translations in id order.
 *
 * Keyset pagination on `t.id` rather than OFFSET: the set grows while a
 * backfill runs (7,245 sign-offs landed in the first week of November alone),
 * and OFFSET would skip rows as earlier ones shift. Ordering by id also makes
 * the highest id seen a resumable cursor.
 */
export async function* streamTranslations(
  sql: Sql,
  options: {
    batchSize?: number;
    afterId?: number;
    book?: string;
    limit?: number;
    floor?: VerificationFloor;
  } = {},
): AsyncGenerator<TranslationRow> {
  const batchSize = options.batchSize ?? 500;
  let after = options.afterId ?? 0;
  let yielded = 0;

  for (;;) {
    const remaining = options.limit ? options.limit - yielded : batchSize;
    if (remaining <= 0) return;

    const rows = await sql.unsafe<TranslationRow[]>(
      `
      SELECT
        t.id::text              AS "translationId",
        t."hadithId"::text      AS "hadithId",
        t.language              AS "rawLanguage",
        COALESCE(t.version, 0)  AS "version",
        t.translation           AS "text",
        t.stage                 AS "stage",
        t."verifiedCheckedAt"     AS "signedOffAt",
        t."verifiedCheckedByName" AS "signedOffBy",
        h.status                AS "grade",
        h."conventionalId"      AS "conventionalId",
        b.name                  AS "collection",
        ${CHAPTER_SQL}
      FROM "Hadithtranslations" t
      JOIN "Hadiths" h       ON h.id = t."hadithId"
      JOIN "Hadithbooks" b   ON b.id = h."hadithbookId"
      LEFT JOIN "BookVolumes" bv ON bv.id = h."bookVolumeId"
      WHERE ${publishableSql(options.floor ?? DEFAULT_FLOOR)}
        AND t.id > $1
        ${options.book ? "AND b.name = $3" : ""}
      ORDER BY t.id
      LIMIT $2
      `,
      options.book
        ? [after, Math.min(batchSize, remaining), options.book]
        : [after, Math.min(batchSize, remaining)],
    );

    if (rows.length === 0) return;
    for (const row of rows) {
      yield row;
      yielded += 1;
    }
    after = Number(rows[rows.length - 1]!.translationId);
  }
}

/**
 * Build a `translation.signed_off` event, or explain why the row cannot be one.
 *
 * Returns a reason rather than throwing, because a backfill has to be able to
 * report "284 rows could never be published, here is why" and keep going. A
 * throw would stop the pass at the first unpublishable language.
 */
export function buildTranslationEvent(
  row: TranslationRow,
  gradeAssessedBooks: ReadonlySet<string>,
): { ok: true; event: TranslationSignedOff } | { ok: false; reason: string } {
  const language = resolveLanguage(row.rawLanguage, row.text ?? "");
  if (!language) {
    return { ok: false, reason: `unresolvable language ${JSON.stringify(row.rawLanguage)}` };
  }
  const text = (row.text ?? "").trim();
  if (!text) return { ok: false, reason: "empty text" };

  // The gate is the stage, checked a second time and independently of the
  // query — the same defence-in-depth the consumer applies to grades.
  if (row.stage !== "PROCESSED") {
    return { ok: false, reason: `stage is ${JSON.stringify(row.stage)}, not PROCESSED` };
  }

  // The stronger claim is made only when the row carries BOTH the instant and
  // the name. A sign-off timestamp with no signer means the sign-off path
  // wrote a partial record, which is worth reporting rather than downgrading.
  const signedOffBy = (row.signedOffBy ?? "").trim();
  const hasSignOff = Boolean(row.signedOffAt);
  if (hasSignOff && !signedOffBy) {
    return { ok: false, reason: "verifiedCheckedAt set but verifiedCheckedByName empty" };
  }
  const verification = hasSignOff ? ("human_verified" as const) : ("ai_checked" as const);

  // Upstream's `reference` column is empty on every signed-off row, so the
  // citation is synthesised from the collection and the conventional number —
  // which is 100% populated. Synthesised, never invented: both parts are real.
  const reference = row.conventionalId
    ? `${row.collection} ${row.conventionalId}`
    : row.collection;

  const candidate = {
    event: "translation.signed_off" as const,
    translationId: row.translationId,
    language,
    version: Number(row.version) || 0,
    hadith: {
      hadithId: row.hadithId,
      grade: row.grade,
      gradeAssessed: gradeAssessedBooks.has(row.collection),
      reference,
      collection: row.collection,
      ...(row.conventionalId ? { conventionalId: String(row.conventionalId) } : {}),
      ...(row.chapterName ? { chapterName: row.chapterName } : {}),
      ...(row.chapterName && row.chapterSource
        ? {
            chapter: {
              name: row.chapterName,
              ...(row.chapterNameArabic ? { nameArabic: row.chapterNameArabic } : {}),
              ...(row.chapterNumber ? { number: row.chapterNumber } : {}),
              source: row.chapterSource,
            },
          }
        : {}),
      // Chains are sourced separately upstream and are not yet loaded:
      // measured 2026-11-08, 0 of 7,708 publishable hadith have one. Empty is
      // contract-legal and honest; a fabricated chain would not be.
      narrators: [],
      topics: [],
      keywords: [],
    },
    text,
    // isnadText omitted deliberately — no source column exists anywhere upstream.
    provenance: {
      stage: row.stage,
      // Explicit, not implied. Without this every event defaulted to
      // `ai_checked`, which UNDERSTATES the 26,030 rows that do carry a named
      // signer — wrong in the opposite direction to the gate bug above.
      verification,
      ...(hasSignOff
        ? { signedOffAt: new Date(row.signedOffAt!).toISOString(), signedOffBy }
        : {}),
      sourceSystem: "hadith-translation" as const,
    },
  };

  // Validated against the contract here, not merely typed. This is the same
  // check the consumer performs, so a bootstrap run that passes proves the
  // producer and the contract agree about real rows.
  const parsed = InboundEvent.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, reason: `contract: ${JSON.stringify(parsed.error.flatten().fieldErrors)}` };
  }
  return { ok: true, event: parsed.data as TranslationSignedOff };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Qur'an
 * ────────────────────────────────────────────────────────────────────────── */

interface VerseRow {
  /** Upstream row id. Used only as the pagination cursor, never published. */
  rowId: number;
  verseKey: string;
  surah: number;
  ayah: number;
  textUthmani: string | null;
  textSimple: string | null;
  textIndoPak: string | null;
  translationEnglish: string | null;
  translationUrdu: string | null;
  juz: number | null;
  hizb: number | null;
  ruku: number | null;
  page: number | null;
  sajdah: number | null;
}

/**
 * Stream the Qur'an.
 *
 * All 6,236 verses, complete in Arabic plus English and Urdu — measured, not
 * assumed. Small enough to load in one pass, which is why the Qur'an is
 * published before the tafsir: commentary with no verse to attach to is held,
 * and the ordering removes the problem instead of papering over it.
 *
 * `surahId` is upstream's surah number. The embeddings upstream already holds
 * (768-dimension, all three languages, fully populated) are deliberately NOT
 * read: vectors from a different model share no space with the ones this system
 * produces, and mixing them would make cosine distance meaningless.
 */
export async function* streamVerses(
  sql: Sql,
  options: { batchSize?: number; afterKeyOrder?: number } = {},
): AsyncGenerator<VerseRow> {
  const batchSize = options.batchSize ?? 1000;
  let after = options.afterKeyOrder ?? 0;

  for (;;) {
    const rows = await sql<VerseRow[]>`
      SELECT
        v.id                    AS "rowId",
        v."verseKey"            AS "verseKey",
        v."surahId"             AS "surah",
        v."verseNumber"         AS "ayah",
        v."textUthmani"         AS "textUthmani",
        v."textImlaeiSimple"    AS "textSimple",
        v."textIndoPak"         AS "textIndoPak",
        v."translationEnglish"  AS "translationEnglish",
        v."translationUrdu"     AS "translationUrdu",
        v."juzNumber"           AS "juz",
        v."hizbNumber"          AS "hizb",
        v."rukuNumber"          AS "ruku",
        v."pageNumber"          AS "page",
        v."sajdahNumber"        AS "sajdah"
      FROM "Verses" v
      WHERE v."isDeleted" IS DISTINCT FROM true
        AND v.id > ${after}
      ORDER BY v.id
      LIMIT ${batchSize}
    `;
    if (rows.length === 0) return;
    for (const row of rows) yield row;
    after = rows[rows.length - 1]!.rowId;
  }
}

export function buildVerseEvent(
  row: VerseRow,
): { ok: true; event: VersePublished } | { ok: false; reason: string } {
  const text = (row.textUthmani ?? "").trim();
  if (!text) return { ok: false, reason: "no Uthmani text" };

  const candidate = {
    event: "verse.published" as const,
    verseKey: row.verseKey,
    surah: row.surah,
    ayah: row.ayah,
    // Upstream rows carry no version column; 0 is the initial load and a
    // later feed can increment past it.
    version: 0,
    textUthmani: text,
    ...(row.textSimple ? { textSimple: row.textSimple } : {}),
    ...(row.textIndoPak ? { textIndoPak: row.textIndoPak } : {}),
    translations: {
      ...(row.translationEnglish ? { en: row.translationEnglish } : {}),
      ...(row.translationUrdu ? { ur: row.translationUrdu } : {}),
    },
    ...(row.juz ? { juz: row.juz } : {}),
    ...(row.hizb ? { hizb: row.hizb } : {}),
    ...(row.ruku ? { ruku: row.ruku } : {}),
    ...(row.page ? { page: row.page } : {}),
    ...(row.sajdah ? { sajdah: row.sajdah } : {}),
    provenance: {
      sourceSystem: "hadith-translation" as const,
      tier: "sovereign" as const,
      // The one node type in the graph that is revelation. Nothing else may
      // ever be written with this rung.
      rung: "revelation" as const,
      reviewState: "imported" as const,
    },
  };

  const parsed = InboundEvent.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, reason: `contract: ${JSON.stringify(parsed.error.flatten().fieldErrors)}` };
  }
  return { ok: true, event: parsed.data as VersePublished };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Tafsir
 * ────────────────────────────────────────────────────────────────────────── */

interface TafsirRow {
  sectionId: string;
  verseKey: string;
  editionId: string;
  editionName: string;
  editionAuthor: string | null;
  editionLanguage: string | null;
  sectionTitle: string | null;
  content: string | null;
  rowLanguage: string | null;
}

/**
 * Editions that are real.
 *
 * `Books` ids 1-13 are test rows with junk metadata — one is authored by
 * "Imam bukhariample Author" — and ids 18-32 are the fifteen editions
 * bulk-imported on 2026-02-01 that make up all 93,156 sections. Scoping by the
 * presence of sections rather than by an id range keeps that true if the set
 * changes.
 */
export async function* streamTafsir(
  sql: Sql,
  options: { batchSize?: number; afterId?: number; edition?: string; limit?: number } = {},
): AsyncGenerator<TafsirRow> {
  const batchSize = options.batchSize ?? 500;
  let after = options.afterId ?? 0;
  let yielded = 0;

  for (;;) {
    const remaining = options.limit ? options.limit - yielded : batchSize;
    if (remaining <= 0) return;

    const rows = await sql.unsafe<TafsirRow[]>(
      `
      SELECT
        s.id::text        AS "sectionId",
        v."verseKey"      AS "verseKey",
        b.id::text        AS "editionId",
        b.name            AS "editionName",
        NULLIF(btrim(COALESCE(b.author,'')),'') AS "editionAuthor",
        b.language        AS "editionLanguage",
        s."sectionTitle"  AS "sectionTitle",
        s.content         AS "content",
        s.language        AS "rowLanguage"
      FROM "VerseTafseerSections" s
      JOIN "Verses" v ON v.id = s."verseId"
      JOIN "Books"  b ON b.id = s."bookId"
      WHERE s."isDeleted" IS DISTINCT FROM true
        AND s.id > $1
        ${options.edition ? "AND b.name = $3" : ""}
      ORDER BY s.id
      LIMIT $2
      `,
      options.edition
        ? [after, Math.min(batchSize, remaining), options.edition]
        : [after, Math.min(batchSize, remaining)],
    );

    if (rows.length === 0) return;
    for (const row of rows) {
      yield row;
      yielded += 1;
    }
    after = Number(rows[rows.length - 1]!.sectionId);
  }
}

export function buildTafsirEvent(
  row: TafsirRow,
): { ok: true; event: TafsirPublished } | { ok: false; reason: string } {
  const content = (row.content ?? "").trim();
  if (!content) return { ok: false, reason: "empty content" };

  // Both the section's own label and the edition's are tried before falling
  // back to the script, because a third of sections are labelled "Unknown"
  // while their text says plainly what they are. See ./language.ts.
  const language =
    resolveLanguage(row.rowLanguage, content) ?? resolveLanguage(row.editionLanguage, content);
  if (!language) {
    return { ok: false, reason: `unresolvable language for edition ${row.editionName}` };
  }

  const candidate = {
    event: "tafsir.published" as const,
    sectionId: row.sectionId,
    verseKey: row.verseKey,
    edition: {
      editionId: row.editionId,
      name: row.editionName,
      ...(row.editionAuthor ? { author: row.editionAuthor } : {}),
      language,
    },
    version: 0,
    ...(row.sectionTitle ? { sectionTitle: row.sectionTitle } : {}),
    content,
    language,
    order: 0,
    provenance: {
      sourceSystem: "hadith-translation" as const,
      tier: "sovereign" as const,
      // A named scholar's reading of a verse — never revelation, however
      // well sourced the edition is.
      rung: "interpretation" as const,
      // Bulk imported 2026-02-01 and never reviewed. This is what stops an
      // answer saying "Islam says" where it should say "Ibn Kathir holds".
      reviewState: "imported" as const,
    },
  };

  const parsed = InboundEvent.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, reason: `contract: ${JSON.stringify(parsed.error.flatten().fieldErrors)}` };
  }
  return { ok: true, event: parsed.data as TafsirPublished };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Verse-hadith links
 * ────────────────────────────────────────────────────────────────────────── */

interface VerseHadithRow {
  linkId: string;
  verseKey: string;
  hadithId: string;
}

/**
 * Links asserted upstream between a verse and a hadith bearing on it.
 *
 * Tier A and structural: it comes from upstream's own table, not from a model
 * noticing a resemblance. Measured 2026-11-08 there are 5,214 of them over
 * 1,425 verses, of which only 171 hadith are currently publishable — so most
 * will be held until the corpus catches up, which is expected rather than an
 * error.
 */
export async function* streamVerseHadithLinks(
  sql: Sql,
  options: { batchSize?: number; afterId?: number } = {},
): AsyncGenerator<VerseHadithRow> {
  const batchSize = options.batchSize ?? 1000;
  let after = options.afterId ?? 0;

  for (;;) {
    const rows = await sql<VerseHadithRow[]>`
      SELECT vh.id::text AS "linkId", v."verseKey" AS "verseKey", vh."hadithId"::text AS "hadithId"
      FROM "VerseHadiths" vh
      JOIN "Verses" v ON v.id = vh."verseId"
      WHERE vh.id > ${after}
      ORDER BY vh.id
      LIMIT ${batchSize}
    `;
    if (rows.length === 0) return;
    for (const row of rows) yield row;
    after = Number(rows[rows.length - 1]!.linkId);
  }
}

export function buildVerseHadithEvent(
  row: VerseHadithRow,
): { ok: true; event: VerseHadithLinked } | { ok: false; reason: string } {
  const candidate = {
    event: "verse_hadith.linked" as const,
    linkId: row.linkId,
    verseKey: row.verseKey,
    hadithId: row.hadithId,
    version: 0,
    provenance: {
      sourceSystem: "hadith-translation" as const,
      tier: "sovereign" as const,
      rung: "transmitted" as const,
      reviewState: "imported" as const,
    },
  };

  const parsed = InboundEvent.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, reason: `contract: ${JSON.stringify(parsed.error.flatten().fieldErrors)}` };
  }
  return { ok: true, event: parsed.data as VerseHadithLinked };
}

export type { TafsirRow, TranslationRow, VerseHadithRow, VerseRow };
export type { Language };
