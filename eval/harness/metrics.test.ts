/**
 * Metric tests.
 *
 * A scoring bug is the worst kind of bug in an eval harness: it does not
 * crash, it reports a wrong number, and everyone believes it. These cases fix
 * the arithmetic so a refactor cannot quietly change what "recall 0.8" means.
 */

import { describe, expect, test } from "bun:test";
import { precisionAtK, recallAtK, reciprocalRank, report, type ScoredQuery } from "./metrics.ts";

const query = (over: Partial<ScoredQuery> = {}): ScoredQuery => ({
  id: "q",
  language: "en",
  retrieved: [],
  must: [],
  should: [],
  ...over,
});

describe("recallAtK", () => {
  test("counts only required ahadith inside the cutoff", () => {
    const q = query({ retrieved: ["a", "b", "c"], must: ["a", "c"] });
    expect(recallAtK(q, 3)).toBe(1);
    // "c" sits at position 3, so a top-2 cutoff finds only half.
    expect(recallAtK(q, 2)).toBe(0.5);
  });

  test("a question with nothing required scores 1", () => {
    // The refusal cases: the corpus genuinely cannot answer, so retrieving
    // nothing is correct and must not be scored as a miss.
    expect(recallAtK(query({ retrieved: [] }), 5)).toBe(1);
  });

  test("missing everything scores 0", () => {
    expect(recallAtK(query({ retrieved: ["x"], must: ["a"] }), 5)).toBe(0);
  });
});

describe("precisionAtK", () => {
  test("treats should-haves as wanted, not as noise", () => {
    const q = query({ retrieved: ["a", "b", "x", "y"], must: ["a"], should: ["b"] });
    expect(precisionAtK(q, 4)).toBe(0.5);
  });

  test("an empty result set scores 0 rather than dividing by zero", () => {
    expect(precisionAtK(query({ must: ["a"] }), 5)).toBe(0);
  });
});

describe("reciprocalRank", () => {
  test("rewards finding the answer near the top", () => {
    expect(reciprocalRank(query({ retrieved: ["a"], must: ["a"] }))).toBe(1);
    expect(reciprocalRank(query({ retrieved: ["x", "a"], must: ["a"] }))).toBe(0.5);
  });

  test("is 0 when nothing required was found", () => {
    expect(reciprocalRank(query({ retrieved: ["x"], must: ["a"] }))).toBe(0);
  });
});

describe("report", () => {
  test("splits by language and never averages across them", () => {
    // The failure this guards against: strong English recall masking weak Urdu
    // recall behind a single acceptable-looking number.
    const rows = report([
      query({ id: "1", language: "en", retrieved: ["a"], must: ["a"] }),
      query({ id: "2", language: "ur", retrieved: ["x"], must: ["a"] }),
    ]);

    expect(rows.map((r) => r.language)).toEqual(["en", "ur"]);
    expect(rows[0]?.recallAt5).toBe(1);
    expect(rows[1]?.recallAt5).toBe(0);
  });
});
