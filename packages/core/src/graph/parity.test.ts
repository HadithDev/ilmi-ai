/**
 * The live and batched write paths must set the same properties.
 *
 * They have diverged twice, and both times the batched path was right and the
 * live path — the one production actually uses, fed by the queue — silently
 * wrote less:
 *
 *  1. `signedOffBy` had no `?? null` in the live path, so the bolt driver
 *     dropped the parameter and Neo4j rejected the statement for every
 *     `ai_checked` event. That one at least failed loudly.
 *  2. `verification` was simply absent from the live path. 77 real messages
 *     drained through it, every log line said "translation applied", and the
 *     property was not there.
 *
 * The second is why this test exists. A per-path unit test cannot catch it:
 * each path works perfectly against its own expectations. Only comparing them
 * does.
 *
 * Comparing source text is crude. It is also the only check that fails when
 * someone adds a property to one Cypher statement and forgets the other.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Dynamic property writes, e.g. `h[$matnKey] = …` or `h[row.matnKey] = …`. */
function dynamicProperties(source: string): Set<string> {
  const names = new Set<string>();
  // h[$fooKey] / h[row.fooKey] — normalised to the key's name.
  for (const m of source.matchAll(/h\[(?:\$|row\.)(\w+)\]\s*=/g)) names.add(m[1]!);
  // h['verification_' + …] and h[$verificationKey] both mean the same write,
  // so the concatenated form is normalised to a comparable name.
  for (const m of source.matchAll(/h\['(\w+?)_'\s*\+/g)) names.add(`${m[1]}Key`);
  return names;
}

/** Static property writes, e.g. `h.grade = $grade`. */
function staticProperties(source: string): Set<string> {
  const names = new Set<string>();
  for (const m of source.matchAll(/\bh\.(\w+)\s*=/g)) names.add(m[1]!);
  return names;
}

const read = (file: string) => readFileSync(join(import.meta.dir, file), "utf8");

describe("the live and batched hadith writers", () => {
  const live = read("upsert.ts");
  const batched = read("batch.ts");

  it("set the same static properties on a Hadith", () => {
    const onlyLive = [...staticProperties(live)].filter((p) => !staticProperties(batched).has(p));
    const onlyBatched = [...staticProperties(batched)].filter((p) => !staticProperties(live).has(p));
    expect({ onlyLive, onlyBatched }).toEqual({ onlyLive: [], onlyBatched: [] });
  });

  it("set the same per-language properties", () => {
    // Normalised, because the two spell the key differently: the live path
    // passes `$verificationKey`, the batched one concatenates a prefix.
    const norm = (s: Set<string>) => [...s].map((k) => k.replace(/Key$/, "")).sort();
    expect(norm(dynamicProperties(live))).toEqual(norm(dynamicProperties(batched)));
  });
});
