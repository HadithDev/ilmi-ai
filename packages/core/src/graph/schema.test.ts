/**
 * The property names in the schema must match the ones ingestion writes.
 *
 * This exists because they did not, and nothing noticed for weeks. The
 * `hadith_text` full-text index was declared over `matnAr`/`matnUr`/`matnEn`
 * while `upsert.ts` writes `matn_ar`/`matn_ur`/`matn_en`, so the index covered
 * only `reference`.
 *
 * The reason it went unnoticed is the important part: a full-text index over
 * properties that do not exist is not an error. Neo4j reports it ONLINE at
 * 100%, `SHOW INDEXES` looks healthy, and queries simply return nothing. The
 * symptom is indistinguishable from an empty corpus — searching "prayer"
 * returned 0 hits against 1,786 narrations containing the word.
 *
 * A live-database test would have caught it too, but this one runs in `bun
 * test` with no stack up, so it cannot be skipped when the stack is down.
 */

import { describe, expect, it } from "bun:test";
import { Language } from "@ilmi/contracts";
import { FULLTEXT_INDEXES, VECTOR_DIMENSIONS } from "./schema.ts";
import { matnKey, versionKey } from "./upsert.ts";

/** Pull `ON EACH [a.x, a.y]` out of a Cypher DDL statement. */
function indexedProperties(statement: string): string[] {
  const body = /ON EACH \[([^\]]+)\]/.exec(statement)?.[1];
  if (!body) throw new Error(`no ON EACH clause in: ${statement}`);
  return body.split(",").map((part) => part.trim().split(".").slice(1).join("."));
}

function statementNamed(name: string): string {
  const found = FULLTEXT_INDEXES.find((s) => s.includes(`FULLTEXT INDEX ${name} `));
  if (!found) throw new Error(`no full-text index declared named ${name}`);
  return found;
}

describe("full-text index declarations", () => {
  it("indexes the matn property that ingestion actually writes, for every language", () => {
    const indexed = indexedProperties(statementNamed("hadith_text"));

    for (const language of Language.options) {
      // The exact key the ingestion path writes. If `matnKey` changes shape,
      // this fails rather than the index silently going blind.
      expect(indexed).toContain(matnKey(language));
    }
  });

  it("does not index a property no writer produces", () => {
    const indexed = indexedProperties(statementNamed("hadith_text"));
    const written = new Set<string>([
      ...Language.options.map(matnKey),
      ...Language.options.map(versionKey),
      "reference",
      "collection",
      "chapterName",
      "grade",
      "gradeAssessed",
      "hadithId",
      "rung",
      "tier",
    ]);

    // An indexed property nothing writes is the exact failure this file
    // exists for: silent, healthy-looking, and returns no rows.
    for (const property of indexed) {
      expect(written.has(property)).toBe(true);
    }
  });

  it("gives every declared full-text index a name and a label", () => {
    for (const statement of FULLTEXT_INDEXES) {
      expect(statement).toMatch(/FULLTEXT INDEX \w+ IF NOT EXISTS/);
      expect(statement).toMatch(/FOR \(\w+:\w+\)/);
      expect(indexedProperties(statement).length).toBeGreaterThan(0);
    }
  });
});

describe("vector dimensions", () => {
  it("is a single constant, because a mismatch fails only at query time", () => {
    // 1024 matches bge-m3's native width. Changing it means re-embedding the
    // whole corpus — a deliberate rebuild, never an incidental edit.
    expect(VECTOR_DIMENSIONS).toBe(1024);
  });
});
