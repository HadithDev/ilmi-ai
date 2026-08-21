/**
 * The eval runner.
 *
 * Loads the gold set, puts every question through retrieval, scores the
 * results and writes a report. It talks to `Retriever` directly rather than
 * over HTTP — measuring the thing itself, not a web server wrapped around it.
 */

import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { loadGoldSet } from "./gold.ts";
import { report, type ScoredQuery } from "./metrics.ts";
import type { Retriever } from "@ilmi/core";

const GOLD_DIR = join(import.meta.dir, "..", "gold");
const REPORT_DIR = join(import.meta.dir, "..", "reports");

/** How many results to ask for. Wider than any answer uses, so recall@10 is
 *  measurable without a second run. */
const RETRIEVE_LIMIT = 10;

export async function runEval(retriever: Retriever, label: string) {
  const gold = await loadGoldSet(GOLD_DIR);
  if (gold.length === 0) throw new Error(`No gold entries found in ${GOLD_DIR}`);

  const scored: ScoredQuery[] = [];

  for (const entry of gold) {
    const result = await retriever.retrieve({
      question: entry.question,
      language: entry.language,
      limit: RETRIEVE_LIMIT,
    });

    scored.push({
      id: entry.id,
      language: entry.language,
      retrieved: result.hadiths.map((hadith) => hadith.hadithId),
      must: entry.expect.must,
      should: entry.expect.should,
    });
  }

  const languages = report(scored);

  // Timestamp is captured here rather than inside the metrics so the scoring
  // functions stay pure and testable.
  const output = {
    label,
    ranAt: new Date().toISOString(),
    totalQueries: scored.length,
    languages,
    queries: scored,
  };

  await mkdir(REPORT_DIR, { recursive: true });
  await writeFile(join(REPORT_DIR, `${label}.json`), JSON.stringify(output, null, 2));

  return output;
}

/** Human-readable summary. Per language, deliberately never averaged. */
export function printReport(output: Awaited<ReturnType<typeof runEval>>): void {
  console.log(`\n${output.label} — ${output.totalQueries} queries\n`);
  console.log("lang   n    recall@5  recall@10  prec@5   mrr");
  console.log("────────────────────────────────────────────────");
  for (const row of output.languages) {
    console.log(
      [
        row.language.padEnd(6),
        String(row.queries).padEnd(4),
        row.recallAt5.toFixed(3).padEnd(9),
        row.recallAt10.toFixed(3).padEnd(10),
        row.precisionAt5.toFixed(3).padEnd(8),
        row.mrr.toFixed(3),
      ].join(" "),
    );
  }
  console.log("");
}

// Running this directly needs a retriever, which needs a graph and an
// embedding model — neither exists until Phase 1. The gold set and the
// scoring are built first on purpose: the baseline has to have something to
// be measured against before there is anything to measure.
if (import.meta.main) {
  console.error(
    "Nothing to evaluate yet: retrieval arrives in Phase 1.\n" +
      "The gold set and metrics exist first so Phase 1 has a baseline to beat.\n" +
      "`loadGoldSet` and the metric functions are testable today — run `bun test`.",
  );
  process.exit(1);
}
