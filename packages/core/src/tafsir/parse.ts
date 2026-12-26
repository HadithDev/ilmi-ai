/**
 * A QUL tafsir export, read and checked, before anything touches the database.
 *
 * QUL's table has one row per ayah: `ayah_key`, `group_ayah_key`, `from_ayah`,
 * `to_ayah`, `ayah_keys`, `text`. When one passage explains several ayahs, the
 * text sits on the group's first ayah and the others have empty text pointing
 * at it. So a SECTION is a row with text, and every ayah reaches its section
 * through its group key.
 *
 * Measured on all 108 exports (2026-12-26): one schema throughout; 104 files
 * have exactly 6,236 rows; four repeat every row twice. Three repeat it byte
 * for byte and are de-duplicated after proving the copies identical. The
 * French mukhtasar's copies disagree on 79:20-21 (its first copy gives 79:20
 * the commentary of 79:21); that file names the ayahs to take from the later
 * copy in the manifest, and the discarded rows are kept in the import log.
 *
 * Anything that would make the import lose or invent text is an error that
 * refuses the edition. Oddities that lose nothing are recorded as anomalies in
 * the import log.
 */

import { createHash } from "node:crypto";
import { Database } from "bun:sqlite";
import { ValidationError } from "../errors.ts";
import { htmlToPlain } from "./html.ts";
import { allAyahKeys, compareAyahKeys, parseAyahKey } from "./quran.ts";
import { readZip } from "./zip.ts";

export interface ParsedSection {
  ayahKey: string;
  fromSurah: number;
  fromAyah: number;
  toSurah: number;
  toAyah: number;
  ayahKeys: string[];
  textHtml: string;
  textPlain: string;
}

export interface ParsedTafsir {
  sections: ParsedSection[];
  stats: {
    rowsInFile: number;
    distinctAyahs: number;
    duplicateRows: number;
    sections: number;
    uncoveredAyahs: number;
    htmlChars: number;
    plainChars: number;
    /** md5 of every section's text_html joined in reading order. */
    contentMd5: string;
  };
  anomalies: Record<string, unknown>;
}

interface QulRow {
  ayah_key: string;
  group_ayah_key: string | null;
  from_ayah: string | null;
  to_ayah: string | null;
  ayah_keys: string | null;
  text: string | null;
}

const COLUMNS = ["ayah_key", "group_ayah_key", "from_ayah", "to_ayah", "ayah_keys", "text"];

/** md5 of the section texts in reading order; the importer recomputes it from the database. */
export function contentMd5(textsInReadingOrder: Iterable<string>): string {
  const h = createHash("md5");
  for (const t of textsInReadingOrder) h.update(t, "utf8");
  return h.digest("hex");
}

/** Unzips a QUL export and returns its SQLite bytes. Exactly one .db file is expected. */
export function sqliteFromZip(zip: Uint8Array): Uint8Array {
  const dbs = readZip(zip).filter((e) => e.name.endsWith(".db") || e.name.endsWith(".sqlite"));
  if (dbs.length !== 1) throw new ValidationError(`expected one SQLite file in the zip, found ${dbs.length}`);
  return dbs[0]!.data;
}

/** The export has every ayah row but no text on any of them. */
export class EmptyTafsirError extends ValidationError {
  constructor() {
    super("the file has no tafsir text at all");
  }
}

export interface ParseOptions {
  /** Ayahs whose repeated rows may disagree; the LATER row wins and the earlier is logged verbatim. */
  laterCopyWins?: readonly string[] | undefined;
}

export function parseQulTafsir(sqlite: Uint8Array, opts: ParseOptions = {}): ParsedTafsir {
  const db = Database.deserialize(sqlite, true);
  try {
    return parseRows(readRows(db), opts);
  } finally {
    db.close();
  }
}

function readRows(db: Database): QulRow[] {
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  if (tables.length !== 1 || tables[0]!.name !== "tafsir") {
    throw new ValidationError(`expected one table named tafsir, found: ${tables.map((t) => t.name).join(", ")}`);
  }
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(tafsir)").all().map((c) => c.name);
  if (cols.join(",") !== COLUMNS.join(",")) throw new ValidationError(`unexpected tafsir columns: ${cols.join(", ")}`);
  return db.query<QulRow, []>(`SELECT ${COLUMNS.join(", ")} FROM tafsir`).all();
}

export function parseRows(rows: readonly QulRow[], opts: ParseOptions = {}): ParsedTafsir {
  const anomalies: Record<string, unknown> = {};
  const note = (kind: string, detail: unknown) => {
    const list = (anomalies[kind] ??= []) as unknown[];
    if (list.length < 20) list.push(detail);
    anomalies[`${kind}_count`] = ((anomalies[`${kind}_count`] as number | undefined) ?? 0) + 1;
  };

  // 1. One row per ayah. A repeated key is dropped only if it is an exact copy,
  // or if the manifest names that ayah as one where the later copy wins. The
  // losing row goes into the log whole, so nothing in the file is lost.
  const laterWins = new Set(opts.laterCopyWins ?? []);
  const resolved = new Set<string>();
  const discarded: QulRow[] = [];
  const byKey = new Map<string, QulRow>();
  let duplicateRows = 0;
  for (const r of rows) {
    const key = (r.ayah_key ?? "").trim();
    if (!parseAyahKey(key)) throw new ValidationError(`invalid ayah_key ${JSON.stringify(r.ayah_key)}`);
    const prev = byKey.get(key);
    if (prev) {
      duplicateRows++;
      if (JSON.stringify(prev) === JSON.stringify(r)) continue;
      if (!laterWins.has(key)) {
        throw new ValidationError(`ayah ${key} appears twice with different content; refusing to choose one`);
      }
      discarded.push(prev);
      resolved.add(key);
      byKey.set(key, r);
      continue;
    }
    byKey.set(key, r);
  }
  // A listed ayah that did not conflict means the file changed under the rule.
  const unused = [...laterWins].filter((k) => !resolved.has(k));
  if (unused.length) throw new ValidationError(`manifest resolves conflicts at ${unused.join(", ")} but the file has none there`);
  if (discarded.length) anomalies.conflicting_copy_discarded = discarded;

  // 2. Exactly the 6,236 ayahs, no more, no fewer.
  const expected = allAyahKeys();
  const missing = expected.filter((k) => !byKey.has(k));
  if (missing.length) throw new ValidationError(`${missing.length} ayahs missing, e.g. ${missing.slice(0, 5).join(", ")}`);
  if (byKey.size !== expected.length) throw new ValidationError(`expected ${expected.length} ayahs, found ${byKey.size}`);

  // 3. Sections are rows with text. Text is kept byte for byte, including
  // markup-only text: dropping it would make the content checksum lie.
  const sections: ParsedSection[] = [];
  for (const key of expected) {
    const r = byKey.get(key)!;
    const html = r.text ?? "";
    if (html === "") continue;

    const group = (r.group_ayah_key ?? key).trim();
    if (group !== key) note("text_on_non_group_row", { ayah: key, group });

    const listed = (r.ayah_keys ?? key)
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean);
    const ayahKeys = listed.filter((k) => parseAyahKey(k));
    if (ayahKeys.length !== listed.length) note("invalid_key_in_ayah_keys", { ayah: key, ayah_keys: r.ayah_keys });
    if (!ayahKeys.includes(key)) {
      note("section_not_in_its_own_ayah_keys", { ayah: key, ayah_keys: r.ayah_keys });
      ayahKeys.unshift(key);
    }
    ayahKeys.sort(compareAyahKeys);

    const from = parseAyahKey((r.from_ayah ?? "").trim()) ?? parseAyahKey(ayahKeys[0]!)!;
    const to = parseAyahKey((r.to_ayah ?? "").trim()) ?? parseAyahKey(ayahKeys[ayahKeys.length - 1]!)!;
    if (!r.from_ayah || !r.to_ayah || !parseAyahKey(r.from_ayah.trim()) || !parseAyahKey(r.to_ayah.trim())) {
      note("from_or_to_missing", { ayah: key, from: r.from_ayah, to: r.to_ayah });
    }

    const textPlain = htmlToPlain(html);
    if (textPlain === "") note("markup_only_text", key);
    sections.push({
      ayahKey: key,
      fromSurah: from.surah,
      fromAyah: from.ayah,
      toSurah: to.surah,
      toAyah: to.ayah,
      ayahKeys,
      textHtml: html,
      textPlain,
    });
  }
  if (!sections.length) throw new EmptyTafsirError();

  // 4. Coverage. An ayah with no text of its own points at its section through
  // group_ayah_key; if that section's ayah_keys forgot it, add it, or a lookup
  // by ayah (`ayah_keys @> '{k}'`) would silently miss commentary QUL itself
  // links. What is left points nowhere: the edition says nothing about it.
  const bySectionKey = new Map(sections.map((s) => [s.ayahKey, s]));
  const listedAnywhere = new Set(sections.flatMap((s) => s.ayahKeys));
  for (const key of expected) {
    if (listedAnywhere.has(key)) continue;
    const group = (byKey.get(key)!.group_ayah_key ?? "").trim();
    const target = bySectionKey.get(group);
    if (target && group !== key) {
      target.ayahKeys.push(key);
      target.ayahKeys.sort(compareAyahKeys);
      listedAnywhere.add(key);
      note("ayah_added_from_group_key", { ayah: key, group });
    }
  }
  const uncoveredAyahs = expected.filter((k) => !listedAnywhere.has(k)).length;

  return {
    sections,
    stats: {
      rowsInFile: rows.length,
      distinctAyahs: byKey.size,
      duplicateRows,
      sections: sections.length,
      uncoveredAyahs,
      htmlChars: sections.reduce((n, s) => n + s.textHtml.length, 0),
      plainChars: sections.reduce((n, s) => n + s.textPlain.length, 0),
      contentMd5: contentMd5(sections.map((s) => s.textHtml)),
    },
    anomalies,
  };
}
