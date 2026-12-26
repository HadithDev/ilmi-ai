/**
 * What the tafsir import must never do: lose text, invent text, or pick
 * between two disagreeing copies on its own.
 *
 * The real proof is the full run over all 108 QUL exports, each compared byte
 * for byte against its source (see domain/tafsir.md). These pin the rules that
 * run depends on, so a refactor cannot quietly relax one.
 */

import { describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { deflateRawSync } from "node:zlib";
import { htmlToPlain } from "./html.ts";
import { EmptyTafsirError, parseQulTafsir, parseRows, sqliteFromZip } from "./parse.ts";
import { AYAH_COUNTS, TOTAL_AYAHS, allAyahKeys, compareAyahKeys, parseAyahKey } from "./quran.ts";
import { qulTafsirSources } from "./sources.ts";
import { crc32, readZip } from "./zip.ts";

type Row = { ayah_key: string; group_ayah_key: string | null; from_ayah: string | null; to_ayah: string | null; ayah_keys: string | null; text: string | null };

/** A whole-Qur'an export with one-ayah sections, optionally edited. */
function rows(edit: (r: Row[]) => void = () => {}): Row[] {
  const out = allAyahKeys().map((k) => ({ ayah_key: k, group_ayah_key: k, from_ayah: k, to_ayah: k, ayah_keys: k, text: `<p>on ${k}</p>` }));
  edit(out);
  return out;
}

/** A minimal stored-or-deflated zip, enough to exercise the reader. */
function zip(files: Record<string, Uint8Array>): Uint8Array {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const body = deflateRawSync(data);
    const n = Buffer.from(name);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc32(data), 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc32(data), 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    local.push(h, n, body);
    central.push(c, n);
    offset += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  const count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...local, cd, end]));
}

describe("ayah keys", () => {
  it("counts the 6,236 ayahs of the Uthmani mushaf", () => {
    expect(AYAH_COUNTS.length).toBe(114);
    expect(AYAH_COUNTS.reduce((a, b) => a + b, 0)).toBe(TOTAL_AYAHS);
    expect(allAyahKeys().length).toBe(6236);
  });
  it("refuses keys that do not exist rather than guessing", () => {
    expect(parseAyahKey("2:286")).toEqual({ surah: 2, ayah: 286 } as never);
    for (const k of ["2:287", "0:1", "115:1", "1:0", "1-1", ""]) expect(parseAyahKey(k)).toBeNull();
  });
  it("orders numerically, not as text", () => {
    expect(["2:10", "10:1", "2:9"].sort(compareAyahKeys)).toEqual(["2:9", "2:10", "10:1"]);
  });
});

describe("zip reader", () => {
  it("round-trips and checks the CRC", () => {
    const data = new TextEncoder().encode("بسم الله ".repeat(500));
    const [entry] = readZip(zip({ "a.db": data }));
    expect(entry!.name).toBe("a.db");
    expect(Buffer.from(entry!.data).equals(Buffer.from(data))).toBe(true);
  });
  it("rejects a corrupted body instead of returning damaged bytes", () => {
    const z = zip({ "a.db": new TextEncoder().encode("x".repeat(1000)) });
    z[40] = z[40]! ^ 0xff;
    expect(() => readZip(z)).toThrow();
  });
  it("wants exactly one database in an export", () => {
    const one = new Uint8Array([1]);
    expect(() => sqliteFromZip(zip({ "a.db": one, "b.db": one }))).toThrow();
    expect(() => sqliteFromZip(zip({ "readme.txt": one }))).toThrow();
  });
});

describe("plain text", () => {
  it("keeps the words and drops the markup", () => {
    expect(htmlToPlain("<p>Allah&nbsp;says:</p><p>&#1576;&#1587;&#1605; &amp; more<br>next</p><script>x()</script>"))
      .toBe("Allah says:\n\nبسم & more\nnext");
  });
});

describe("parsing an export", () => {
  it("keeps every section's text byte for byte", () => {
    const p = parseRows(rows());
    expect(p.sections.length).toBe(6236);
    expect(p.sections[0]!.textHtml).toBe("<p>on 1:1</p>");
    expect(p.stats.uncoveredAyahs).toBe(0);
  });

  it("attaches grouped ayahs to the section that explains them", () => {
    const p = parseRows(rows((r) => {
      r[1] = { ...r[1]!, ayah_keys: "1:2,1:3", to_ayah: "1:3" };
      r[2] = { ...r[2]!, group_ayah_key: "1:2", text: "" };
    }));
    const s = p.sections.find((x) => x.ayahKey === "1:2")!;
    expect(s.ayahKeys).toEqual(["1:2", "1:3"]);
    expect(p.sections.some((x) => x.ayahKey === "1:3")).toBe(false);
  });

  it("drops a repeated row only when it is an exact copy", () => {
    const doubled = [...rows(), ...rows()];
    expect(parseRows(doubled).stats.duplicateRows).toBe(6236);
    const differs = [...rows(), ...rows((r) => { r[5] = { ...r[5]!, text: "<p>other</p>" }; })];
    expect(() => parseRows(differs)).toThrow(/appears twice with different content/);
  });

  it("takes the later copy only where the manifest names the ayah, and logs the loser whole", () => {
    const differs = [...rows(), ...rows((r) => { r[5] = { ...r[5]!, text: "<p>right</p>" }; })];
    const p = parseRows(differs, { laterCopyWins: ["1:6"] });
    expect(p.sections.find((s) => s.ayahKey === "1:6")!.textHtml).toBe("<p>right</p>");
    expect(p.anomalies.conflicting_copy_discarded).toEqual([expect.objectContaining({ ayah_key: "1:6", text: "<p>on 1:6</p>" })]);
  });

  it("refuses a resolution rule that no longer matches the file", () => {
    expect(() => parseRows(rows(), { laterCopyWins: ["1:6"] })).toThrow(/has none there/);
  });

  it("refuses a file missing an ayah", () => {
    expect(() => parseRows(rows((r) => r.pop()))).toThrow(/missing/);
  });

  it("says plainly when an export carries no text", () => {
    expect(() => parseRows(rows((r) => r.forEach((x) => (x.text = null))))).toThrow(EmptyTafsirError);
  });

  it("reads QUL's SQLite layout end to end", () => {
    const db = new Database(":memory:");
    db.run("CREATE TABLE tafsir (ayah_key TEXT, group_ayah_key TEXT, from_ayah TEXT, to_ayah TEXT, ayah_keys TEXT, text TEXT)");
    const ins = db.prepare("INSERT INTO tafsir VALUES (?,?,?,?,?,?)");
    for (const r of rows()) ins.run(r.ayah_key, r.group_ayah_key, r.from_ayah, r.to_ayah, r.ayah_keys, r.text);
    const p = parseQulTafsir(sqliteFromZip(zip({ "x.db": db.serialize() })));
    expect(p.stats.sections).toBe(6236);
  });
});

describe("the committed manifest", () => {
  it("validates, and lists 108 QUL tafsirs with unique files", () => {
    const files = qulTafsirSources();
    expect(files.length).toBe(108);
    expect(new Set(files.map((f) => f.url)).size).toBe(108);
    expect(new Set(files.map((f) => f.slug)).size).toBe(108);
  });
});
