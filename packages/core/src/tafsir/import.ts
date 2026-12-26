/**
 * Imports tafsir editions into Ilmi's Postgres. See domain/tafsir.md and adr-026.
 *
 * Safety properties, each enforced here rather than promised:
 *
 * - **Writes only the three tafsir tables.** No statement here names another
 *   table except to count it, before and after, for the log.
 * - **Append-only.** Sections are only ever inserted. A changed source file
 *   becomes a new import; the old one's rows stay.
 * - **Nothing lost on the way in.** Every section's md5 and length are read
 *   back from the database inside the import's transaction and compared with
 *   the file. Any difference rolls the whole edition back.
 * - **Nothing taken in silently.** A download whose md5 or size differs from
 *   the committed manifest is refused, and so is a file that fails parsing.
 *   Each refusal is a `failed` row in tafsir_imports with the reason.
 * - **Idempotent.** An edition whose current import already came from the same
 *   md5 is skipped, so a re-run after a partial failure only does what is left.
 */

import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { tafsirEditions, tafsirImports, tafsirSections } from "../db/schema.ts";
import { EmptyTafsirError, parseQulTafsir, sqliteFromZip, type ParsedTafsir } from "./parse.ts";
import { qulEditionId, type TafsirSourceFile } from "./sources.ts";

export type FetchSource = (file: TafsirSourceFile) => Promise<Uint8Array>;

export interface ImportOptions {
  log?: (line: string) => void;
}

export type EditionOutcome =
  | { editionId: string; slug: string; outcome: "imported"; importId: number; stats: ParsedTafsir["stats"]; anomalies: Record<string, unknown> }
  | { editionId: string; slug: string; outcome: "skipped"; importId: number; reason: string }
  | { editionId: string; slug: string; outcome: "empty"; importId: number }
  | { editionId: string; slug: string; outcome: "failed"; importId: number | null; error: string };

/** Rows per INSERT, also capped by size: some sections are over 100 KB. */
const BATCH_ROWS = 300;
const BATCH_CHARS = 4_000_000;

/** Fetches over HTTPS. The url is QUL's public export link; no credentials. */
export const fetchOverHttp: FetchSource = async (file) => {
  const res = await fetch(file.url, { redirect: "follow" });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${file.url}`);
  return new Uint8Array(await res.arrayBuffer());
};

export function md5Hex(data: Uint8Array): string {
  return createHash("md5").update(data).digest("hex");
}

export async function importTafsirEditions(
  db: Database,
  files: readonly TafsirSourceFile[],
  fetchSource: FetchSource,
  options: ImportOptions = {},
): Promise<EditionOutcome[]> {
  const log = options.log ?? (() => {});
  const outcomes: EditionOutcome[] = [];
  for (const [i, file] of files.entries()) {
    const outcome = await importOne(db, file, fetchSource);
    outcomes.push(outcome);
    const head = `[${i + 1}/${files.length}] ${outcome.editionId} ${file.slug}`;
    if (outcome.outcome === "imported") {
      const s = outcome.stats;
      log(`${head}: imported as #${outcome.importId}: ${s.sections} sections, ${s.distinctAyahs} ayahs, ` +
        `${s.duplicateRows} duplicate rows dropped, ${s.uncoveredAyahs} ayahs without commentary, ` +
        `${s.htmlChars} chars, content md5 ${s.contentMd5}` +
        (Object.keys(outcome.anomalies).length ? `, anomalies: ${anomalySummary(outcome.anomalies)}` : ""));
    } else if (outcome.outcome === "empty") {
      log(`${head}: EMPTY as published (#${outcome.importId}): file verified, no text on any ayah; nothing imported`);
    } else if (outcome.outcome === "skipped") {
      log(`${head}: skipped, ${outcome.reason}`);
    } else {
      log(`${head}: FAILED${outcome.importId ? ` (#${outcome.importId})` : ""}: ${outcome.error}`);
    }
  }
  return outcomes;
}

function anomalySummary(a: Record<string, unknown>): string {
  return Object.entries(a)
    .flatMap(([k, v]) =>
      k.endsWith("_count") ? [`${k.replace(/_count$/, "")}=${v}`]
      : k === "conflicting_copy_discarded" && Array.isArray(v) ? [`${k}=${v.length}`]
      : [])
    .join(" ");
}

async function importOne(db: Database, file: TafsirSourceFile, fetchSource: FetchSource): Promise<EditionOutcome> {
  const editionId = qulEditionId(file.qulId);
  const base = { editionId, slug: file.slug };

  await db
    .insert(tafsirEditions)
    .values({
      editionId,
      source: "qul",
      sourceRef: String(file.qulId),
      slug: file.slug,
      name: file.name,
      language: file.language,
      languageName: file.languageName,
    })
    .onConflictDoNothing();

  const [current] = await db
    .select({ id: tafsirImports.id, md5: tafsirImports.sourceMd5 })
    .from(tafsirEditions)
    .innerJoin(tafsirImports, eq(tafsirImports.id, tafsirEditions.currentImportId))
    .where(and(eq(tafsirEditions.editionId, editionId), eq(tafsirImports.status, "complete")));
  if (current && current.md5 === file.md5) {
    return { ...base, outcome: "skipped", importId: current.id, reason: `already imported from this file (#${current.id})` };
  }
  // An empty export never becomes current, so look for its log row directly.
  const [seenEmpty] = await db
    .select({ id: tafsirImports.id })
    .from(tafsirImports)
    .where(and(eq(tafsirImports.editionId, editionId), eq(tafsirImports.sourceMd5, file.md5), eq(tafsirImports.status, "empty")));
  if (seenEmpty) {
    return { ...base, outcome: "skipped", importId: seenEmpty.id, reason: `already checked this file and found it empty (#${seenEmpty.id})` };
  }

  const [run] = await db
    .insert(tafsirImports)
    .values({
      editionId,
      sourceUrl: file.url,
      sourceFile: file.filename,
      sourceMd5: file.md5,
      sourceBytes: file.bytes,
      sourceUpdatedOn: file.qulUpdatedOn,
      status: "running",
    })
    .returning({ id: tafsirImports.id });
  const importId = run!.id;

  try {
    const zip = await fetchSource(file);
    const md5 = md5Hex(zip);
    if (zip.length !== file.bytes || md5 !== file.md5) {
      throw new Error(
        `download does not match the manifest (got ${zip.length} bytes, md5 ${md5}; expected ${file.bytes}, ${file.md5}). ` +
          "QUL may have re-exported this file: check it and update qul-tafsir-sources.json deliberately.",
      );
    }
    const sqlite = sqliteFromZip(zip);
    if (file.knownEmpty) {
      // Expected to fail with EmptyTafsirError. If it parses, QUL has filled
      // the file in, and the manifest must be updated before it is imported.
      try {
        parseQulTafsir(sqlite, { laterCopyWins: file.laterCopyWins });
      } catch (e) {
        if (!(e instanceof EmptyTafsirError)) throw e;
        await db
          .update(tafsirImports)
          .set({ status: "empty", error: file.note ?? null, finishedAt: sql`now()` })
          .where(eq(tafsirImports.id, importId));
        return { ...base, outcome: "empty", importId };
      }
      throw new Error("the manifest marks this file knownEmpty but it now has text: remove the flag deliberately");
    }
    const parsed = parseQulTafsir(sqlite, { laterCopyWins: file.laterCopyWins });

    await db.transaction(async (tx) => {
      let batch: (typeof tafsirSections.$inferInsert)[] = [];
      let chars = 0;
      const flush = async () => {
        if (batch.length) await tx.insert(tafsirSections).values(batch);
        batch = [];
        chars = 0;
      };
      for (const s of parsed.sections) {
        batch.push({ importId, editionId, ...s });
        chars += s.textHtml.length + s.textPlain.length;
        if (batch.length >= BATCH_ROWS || chars >= BATCH_CHARS) await flush();
      }
      await flush();

      await verifyWritten(tx, importId, parsed);

      await tx
        .update(tafsirImports)
        .set({
          status: "complete",
          ...parsed.stats,
          anomalies: parsed.anomalies,
          finishedAt: sql`now()`,
        })
        .where(eq(tafsirImports.id, importId));
      await tx
        .update(tafsirEditions)
        .set({ currentImportId: importId, updatedAt: sql`now()` })
        .where(eq(tafsirEditions.editionId, editionId));
    });
    return { ...base, outcome: "imported", importId, stats: parsed.stats, anomalies: parsed.anomalies };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await db
      .update(tafsirImports)
      .set({ status: "failed", error, finishedAt: sql`now()` })
      .where(eq(tafsirImports.id, importId));
    return { ...base, outcome: "failed", importId, error };
  }
}

/**
 * Reads back what was just inserted and compares it, section by section, with
 * the file. Throws (rolling the transaction back) on any difference.
 */
async function verifyWritten(tx: Pick<Database, "execute">, importId: number, parsed: ParsedTafsir): Promise<void> {
  const rows = (await tx.execute(sql`
    SELECT ayah_key, md5(text_html) AS md5, octet_length(text_html) AS len, octet_length(text_plain) AS plain_len
    FROM tafsir_sections WHERE import_id = ${importId}
  `)) as unknown as Array<{ ayah_key: string; md5: string; len: number; plain_len: number }>;
  if (rows.length !== parsed.sections.length) {
    throw new Error(`wrote ${rows.length} sections but the file has ${parsed.sections.length}`);
  }
  // Bytes, not characters: Postgres counts code points and JavaScript counts
  // UTF-16 units, which differ on any character outside the BMP.
  const byKey = new Map(rows.map((r) => [r.ayah_key, r]));
  for (const s of parsed.sections) {
    const r = byKey.get(s.ayahKey);
    const expected = createHash("md5").update(s.textHtml, "utf8").digest("hex");
    if (
      !r ||
      r.md5 !== expected ||
      Number(r.len) !== Buffer.byteLength(s.textHtml, "utf8") ||
      Number(r.plain_len) !== Buffer.byteLength(s.textPlain, "utf8")
    ) {
      throw new Error(`section ${s.ayahKey} does not read back as written`);
    }
  }
}

/** Row counts of every table outside the tafsir corpus, for the before/after log. */
export async function countOtherTables(db: Pick<Database, "execute">): Promise<Record<string, number>> {
  const tables = (await db.execute(sql`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      AND table_name NOT LIKE 'tafsir\_%' AND table_name NOT LIKE '\_\_drizzle%'
    ORDER BY table_name
  `)) as unknown as Array<{ table_name: string }>;
  const counts: Record<string, number> = {};
  for (const { table_name } of tables) {
    const [row] = (await db.execute(sql`SELECT count(*)::bigint AS n FROM ${sql.identifier(table_name)}`)) as unknown as Array<{ n: string }>;
    counts[table_name] = Number(row!.n);
  }
  return counts;
}

/** What the corpus holds now: editions, editions with a completed import, and their sections. */
export async function tafsirTotals(db: Pick<Database, "execute">): Promise<{ editions: number; withText: number; currentSections: number }> {
  const [row] = (await db.execute(sql`
    SELECT count(*)::int AS editions, count(current_import_id)::int AS with_text,
           (SELECT count(*)::int FROM tafsir_current_sections) AS current_sections
    FROM tafsir_editions
  `)) as unknown as Array<{ editions: number; with_text: number; current_sections: number }>;
  return { editions: row!.editions, withText: row!.with_text, currentSections: row!.current_sections };
}
