/**
 * Reading a reference out of a question. The database half of the library
 * search is exercised against a real Postgres by `ops/search-eval.ts` and by
 * hand (see adr-028); a mocked database would only test the mock.
 */

import { describe, expect, it } from "bun:test";
import { referencesIn } from "./library.ts";

describe("referencesIn", () => {
  it("reads a collection and number however they are written", () => {
    expect(referencesIn("Sahih Bukhari 6014")).toEqual([{ collection: "bukhari", number: "6014" }]);
    expect(referencesIn("what does Muslim, no. 2564 say")).toEqual([{ collection: "muslim", number: "2564" }]);
    expect(referencesIn("صحیح بخاری ٦٠١٤")).toEqual([{ collection: "bukhari", number: "6014" }]);
    expect(referencesIn("Abu Dawud #4833 and Ibn Majah hadith 224")).toEqual([
      { collection: "daw", number: "4833" },
      { collection: "majah", number: "224" },
    ]);
  });

  it("does not read a number that is not a reference", () => {
    expect(referencesIn("the 7 deadly sins in Muslim")).toEqual([]);
    expect(referencesIn("can a muslim fast 6 days of shawwal")).toEqual([]);
  });
});
