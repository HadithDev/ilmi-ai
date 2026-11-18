/**
 * What multi-step retrieval must never do.
 *
 * It spends money per round and it decides what evidence an answer about
 * religion is built from, so its failure modes matter more than its wins.
 */

import { describe, expect, it } from "bun:test";
import { createAgenticRetriever } from "./agentic.ts";
import type { RetrievalQuery, RetrievalResult, Retriever } from "./types.ts";

function hadith(id: string, score = 1): RetrievalResult["hadiths"][number] {
  return {
    hadithId: id as never,
    reference: `Sahih Bukhari ${id}`,
    collection: "Sahih Bukhari",
    grade: "sahih",
    gradeAssessed: false,
    text: { en: `text ${id}` },
    score,
    via: { kind: "search", matched: "question" },
  } as RetrievalResult["hadiths"][number];
}

/** A retriever that answers from a script, and records what it was asked. */
function scripted(byQuery: Record<string, string[]>, asked: string[] = []): Retriever & { asked: string[] } {
  return {
    asked,
    async retrieve(q: RetrievalQuery): Promise<RetrievalResult> {
      asked.push(q.question);
      return { hadiths: (byQuery[q.question] ?? []).map((id) => hadith(id)), steps: [] };
    },
  } as Retriever & { asked: string[] };
}

/** An LLM that replies from a script. */
function planner(replies: string[]): { complete: () => Promise<string> } {
  let i = 0;
  return { complete: async () => replies[i++] ?? "ENOUGH" };
}

/** No corpus, so traversal finds nothing and the search behaviour is isolated. */
const NO_DB = {
  execute: async () => ({ rows: [] }),
} as never;

const QUERY: RetrievalQuery = { question: "does a mistake break a fast?", language: "en", limit: 10 };

describe("multi-step retrieval", () => {
  it("searches once more for what the first round missed", async () => {
    const base = scripted({
      "does a mistake break a fast?": ["1"],
      "niyyah intention validity of fast": ["2"],
    });
    const r = createAgenticRetriever({
      base,
      db: NO_DB,
      llm: planner(["SEARCH: niyyah intention validity of fast", "ENOUGH"]) as never,
      maxRounds: 2,
    });

    const out = await r.retrieve(QUERY);
    expect(base.asked).toEqual(["does a mistake break a fast?", "niyyah intention validity of fast"]);
    expect(out.hadiths.map((h) => String(h.hadithId))).toEqual(["1", "2"]);
  });

  it("stops when the planner says the evidence is enough", async () => {
    // The common case must stay one search. A loop that always runs to its
    // cap turns every question into three model calls and three searches.
    const base = scripted({ "does a mistake break a fast?": ["1"] });
    const r = createAgenticRetriever({
      base,
      db: NO_DB,
      llm: planner(["ENOUGH"]) as never,
      maxRounds: 3,
    });

    await r.retrieve(QUERY);
    expect(base.asked).toHaveLength(1);
  });

  it("never exceeds its cap, however insistent the planner", async () => {
    // The guard against a twenty-dollar question. The planner here never
    // stops, which is exactly the runaway the cap exists for.
    const base = scripted({
      "does a mistake break a fast?": ["1"],
      a: ["2"],
      b: ["3"],
      c: ["4"],
      d: ["5"],
    });
    const r = createAgenticRetriever({
      base,
      db: NO_DB,
      llm: planner(["SEARCH: a", "SEARCH: b", "SEARCH: c", "SEARCH: d"]) as never,
      maxRounds: 2,
    });

    await r.retrieve(QUERY);
    expect(base.asked).toHaveLength(3); // the original plus two
  });

  it("stops early when a round finds nothing new", async () => {
    // A planner circling a phrasing the corpus cannot answer will keep
    // proposing queries forever. Another round costs money and cannot help.
    const base = scripted({ "does a mistake break a fast?": ["1"], a: ["1"] });
    const r = createAgenticRetriever({
      base,
      db: NO_DB,
      llm: planner(["SEARCH: a", "SEARCH: b"]) as never,
      maxRounds: 3,
    });

    await r.retrieve(QUERY);
    expect(base.asked).toEqual(["does a mistake break a fast?", "a"]);
  });

  it("refuses to repeat a query it has already run", async () => {
    const base = scripted({ "does a mistake break a fast?": ["1"] });
    const r = createAgenticRetriever({
      base,
      db: NO_DB,
      llm: planner(["SEARCH: does a mistake break a fast?"]) as never,
      maxRounds: 2,
    });

    await r.retrieve(QUERY);
    expect(base.asked).toHaveLength(1);
  });

  it("keeps the first round's evidence when the planner fails", async () => {
    // A failed planner must never cost the evidence already found, and must
    // never invent a search of its own.
    const base = scripted({ "does a mistake break a fast?": ["1"] });
    const r = createAgenticRetriever({
      base,
      db: NO_DB,
      llm: { complete: async () => { throw new Error("502"); } } as never,
      maxRounds: 2,
    });

    const out = await r.retrieve(QUERY);
    expect(out.hadiths.map((h) => String(h.hadithId))).toEqual(["1"]);
    expect(base.asked).toHaveLength(1);
  });

  it("does not return the same narration twice across rounds", async () => {
    const base = scripted({
      "does a mistake break a fast?": ["1", "2"],
      a: ["2", "3"],
    });
    const r = createAgenticRetriever({
      base,
      db: NO_DB,
      llm: planner(["SEARCH: a", "ENOUGH"]) as never,
      maxRounds: 2,
    });

    const out = await r.retrieve(QUERY);
    expect(out.hadiths.map((h) => String(h.hadithId)).sort()).toEqual(["1", "2", "3"]);
  });

  it("records every round it took", async () => {
    // The steps are the audit trail. An answer that drew on a second search
    // must be able to say so — "why was this narration here?" is the question
    // this whole system exists to answer.
    const base = scripted({ "does a mistake break a fast?": ["1"], a: ["2"] });
    const r = createAgenticRetriever({
      base,
      db: NO_DB,
      llm: planner(["SEARCH: a", "ENOUGH"]) as never,
      maxRounds: 2,
    });

    const out = await r.retrieve(QUERY);
    expect(out.steps.some((s) => s.edge.includes("search:a"))).toBe(true);
  });
});
