/**
 * The two stores must agree on a vector's identity.
 *
 * `embedding_id` is derived, not generated, and both stores derive it the same
 * way on purpose: it is what makes a corpus movable between them without
 * re-deriving anything. Enrichment is the only expensive step — one model call
 * per narration — so a store migration has to cost a re-embed and never a
 * re-enrich.
 *
 * If these drift, nothing fails. The new store simply fills with rows the old
 * one would not recognise, and a later move silently duplicates every vector.
 */

import { describe, expect, it } from "bun:test";
import { fnv1a } from "../graph/embeddings.ts";

/** The key both stores build. Kept here so a change to either is a test diff. */
function key(hadithId: string, kind: string, language: string, text: string): string {
  return `${hadithId}:${kind}:${language}:${fnv1a(text)}`;
}

describe("embedding key", () => {
  it("is stable for the same text", () => {
    const a = key("281930", "question", "en", "Does a mistake break a fast?");
    const b = key("281930", "question", "en", "Does a mistake break a fast?");
    expect(a).toBe(b);
  });

  it("separates the several questions one narration carries", () => {
    // A narration has many `question` vectors distinguished by nothing but
    // their text — which is exactly why the text is in the key and not just
    // the kind and language.
    const a = key("281930", "question", "en", "Does a mistake break a fast?");
    const b = key("281930", "question", "en", "What if I forgot I was fasting?");
    expect(a).not.toBe(b);
  });

  it("separates languages and kinds", () => {
    const base = key("281930", "question", "en", "x");
    expect(key("281930", "question", "ur", "x")).not.toBe(base);
    expect(key("281930", "scenario", "en", "x")).not.toBe(base);
    expect(key("281931", "question", "en", "x")).not.toBe(base);
  });

  it("produces a bounded key whatever the text length", () => {
    // The key is a primary key and is indexed. A `question` vector's text can
    // be a whole sentence; an unbounded key would put it in the index.
    const long = key("281930", "question", "en", "و".repeat(4000));
    expect(long.length).toBeLessThan(48);
    expect(long).toMatch(/^281930:question:en:[0-9a-f]{8}$/);
  });

  it("hashes to eight hex characters, including for non-Latin script", () => {
    for (const text of ["", "a", "صيام", "روزہ رکھنا", "x".repeat(10_000)]) {
      expect(fnv1a(text)).toMatch(/^[0-9a-f]{8}$/);
    }
  });
});
