/**
 * The tafsir import (adr-024, adr-026), run as a one-off ECS task on the
 * deployed ilmi-server image. Triggered by `.github/workflows/import-tafsir.yml`;
 * everything it prints lands in that workflow's log, and the same facts are
 * kept in the tafsir_imports table.
 *
 *   TAFSIR_ONLY   optional comma-separated QUL slugs or ids; blank = all 108
 *
 * Reads only its own env, not `loadEnv`, for the same reason as the harvest:
 * it needs one of the server's variables and should not fail on the others.
 *
 * Writes only tafsir_editions, tafsir_imports and tafsir_sections. Downloads
 * about 315 MB from QUL's public export links. Spends nothing.
 */

import { z } from "zod";
import { countOtherTables, createDb, fetchOverHttp, importTafsirEditions, qulTafsirSources, tafsirTotals } from "@ilmi/core";

const Env = z.object({
  DATABASE_URL: z.string().min(1),
  TAFSIR_ONLY: z.string().default(""),
});

const env = Env.parse(process.env);
const { db, close } = createDb({ url: env.DATABASE_URL, maxConnections: 2 });

let failed = 0;
try {
  const all = qulTafsirSources();
  const only = env.TAFSIR_ONLY.split(",").map((s) => s.trim()).filter(Boolean);
  const files = only.length ? all.filter((f) => only.includes(f.slug) || only.includes(String(f.qulId))) : all;
  if (only.length && files.length !== only.length) {
    throw new Error(`TAFSIR_ONLY names ${only.length} editions but ${files.length} match the manifest`);
  }
  console.log(`tafsir import: ${files.length} of ${all.length} QUL editions, started ${new Date().toISOString()}`);

  // Every other table, counted before and after. The import never writes to
  // them, so any drop here is someone else's doing, and worth knowing about.
  const before = await countOtherTables(db);
  console.log(`other tables before: ${JSON.stringify(before)}`);

  const outcomes = await importTafsirEditions(db, files, fetchOverHttp, { log: (l) => console.log(l) });

  const after = await countOtherTables(db);
  console.log(`other tables after:  ${JSON.stringify(after)}`);
  const dropped = Object.entries(before).filter(([t, n]) => (after[t] ?? 0) < n);
  console.log(dropped.length ? `WARNING other tables shrank during the run: ${JSON.stringify(dropped)}` : "other tables: none shrank");

  const tally = { imported: 0, skipped: 0, empty: 0, failed: 0 };
  for (const o of outcomes) tally[o.outcome]++;
  failed = tally.failed;
  console.log(`\nsummary: ${JSON.stringify(tally)}; database now holds ${JSON.stringify(await tafsirTotals(db))}`);
  for (const o of outcomes.filter((o) => o.outcome === "failed")) console.log(`  failed: ${o.slug}: ${"error" in o ? o.error : ""}`);
} finally {
  await close();
}
process.exit(failed ? 1 : 0);
