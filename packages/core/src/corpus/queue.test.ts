import { describe, expect, it } from "bun:test";
import { sql } from "drizzle-orm";
import { hadithNeedingEnrichment } from "./queries.ts";
import type { Database } from "../db/client.ts";

/**
 * The enrichment work queue must be able to step over its own failures.
 *
 * ── The bug this exists to stop coming back ────────────────────────────────
 * Selection is `ORDER BY hadith_id LIMIT 50`, and a narration is only removed
 * from the candidate set once its `enrichment_version` is written — which a
 * FAILED narration never gets. So the same page comes back every time.
 *
 * The worker used to filter its failures out of the page in memory. That
 * cannot work: the database had already filled the page with those very rows,
 * so the filtered result was empty, and the worker read an empty page as
 * "nothing left to do" and exited reporting success.
 *
 * On 2026-11-22 that halted a production run with 17,015 narrations still
 * pending. 51 narrations whose enrichment came back failing schema validation
 * sorted ahead of everything else and walled off the entire remaining corpus —
 * three of the six collections had no vectors at all and could not be cited.
 *
 * The fix is to exclude them in SQL so the page advances. These tests assert
 * the clause is actually emitted, because the failure mode is silent: without
 * it the query is still valid, still returns rows, and still looks fine.
 */

/** A stand-in that captures the SQL instead of running it. */
function capturingDb(): { db: Database; lastSql: () => string } {
  let captured = "";
  const db = {
    execute(query: unknown) {
      // drizzle's SQL object renders through the dialect; for assertion
      // purposes its queryChunks carry the literal text we care about.
      captured = JSON.stringify(query);
      return Promise.resolve({ rows: [] });
    },
  } as unknown as Database;
  return { db, lastSql: () => captured };
}

describe("hadithNeedingEnrichment", () => {
  it("emits no NOT IN clause when nothing is excluded", async () => {
    const { db, lastSql } = capturingDb();
    await hadithNeedingEnrichment(db, { version: "v1", limit: 50 });
    expect(lastSql()).not.toContain("NOT IN");
  });

  it("emits no NOT IN clause for an empty exclude list", async () => {
    // An empty `NOT IN ()` is a syntax error, not a harmless no-op, so the
    // empty case has to vanish rather than render.
    const { db, lastSql } = capturingDb();
    await hadithNeedingEnrichment(db, { version: "v1", limit: 50, exclude: [] });
    expect(lastSql()).not.toContain("NOT IN");
  });

  it("excludes the ids it is given, so a page can advance past failures", async () => {
    const { db, lastSql } = capturingDb();
    await hadithNeedingEnrichment(db, {
      version: "v1",
      limit: 50,
      exclude: ["260465", "263875"],
    });
    const rendered = lastSql();
    expect(rendered).toContain("NOT IN");
    // The ids travel as bound parameters, never interpolated into the text.
    expect(rendered).toContain("260465");
    expect(rendered).toContain("263875");
  });

  it("still filters on the version marker when excluding", async () => {
    // The exclusion is additional, not a replacement: dropping the version
    // predicate would re-select the whole corpus on every run.
    const { db, lastSql } = capturingDb();
    await hadithNeedingEnrichment(db, { version: "v1", limit: 50, exclude: ["1"] });
    expect(lastSql()).toContain("enrichment_version");
  });
});

/**
 * Guards the shape of the fix rather than the fix itself: `exclude` has to be
 * an array the caller can build from a Set, because that is what the worker
 * holds. A signature taking a Set would compile and then silently render
 * `NOT IN ({})`.
 */
describe("exclude accepts what the worker actually has", () => {
  it("takes a spread Set without complaint", async () => {
    const failed = new Set<string>(["a", "b"]);
    const { db, lastSql } = capturingDb();
    await hadithNeedingEnrichment(db, { version: "v1", limit: 50, exclude: [...failed] });
    expect(lastSql()).toContain("NOT IN");
    expect(sql).toBeDefined();
  });
});
