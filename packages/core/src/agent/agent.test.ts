/**
 * What the router-first agent must and must not do (adr-017).
 *
 * The expensive failures are the asymmetric ones: an unsourced answer to a
 * religious question, or a citation marker on an answer that cites nothing.
 */

import { describe, expect, it } from "bun:test";
import type { AskRequest } from "@ilmi/contracts";
import type { LlmClient, LlmRequest } from "../llm/client.ts";
import type { EvidenceExpander, RetrievalQuery, RetrievalResult, Retriever } from "../retrieval/index.ts";
import { DEPTH_BUDGET, createAgent, interleave, normaliseForQuote, parseVerdict, unverifiedQuotes } from "./agent.ts";
import { parseDecision } from "./router.ts";
import { CHAT_RULES, GENERAL_RULES, GROUNDING_RULES } from "./types.ts";

function hadith(id: string): RetrievalResult["hadiths"][number] {
  return {
    hadithId: id as never,
    reference: `Sahih Bukhari ${id}`,
    collection: "Sahih Bukhari",
    grade: "sahih",
    gradeAssessed: false,
    text: { en: `text ${id}` },
    score: 1,
    via: { kind: "search", matched: "question" },
  } as RetrievalResult["hadiths"][number];
}

/** A model that answers per job and records every request. */
function fakeLlm(opts: { route: unknown; judge?: string; prose?: string; routeThrows?: boolean }) {
  const calls: LlmRequest[] = [];
  const reply = (req: LlmRequest) => {
    calls.push(req);
    if (req.job === "route") {
      if (opts.routeThrows) throw new Error("402 credits");
      return typeof opts.route === "string" ? opts.route : JSON.stringify(opts.route);
    }
    if (req.job === "reflection") return opts.judge ?? "sufficient";
    return opts.prose ?? "An answer [1] with a stray [9].";
  };
  const llm: LlmClient = {
    complete: async (req) => reply(req),
    stream: (req) =>
      (async function* () {
        yield reply(req);
      })(),
  };
  return { llm, calls, writer: () => calls.find((c) => c.job === "generation" || c.job === "quick")! };
}

function fakeRetriever(byQuery: Record<string, string[]> = {}) {
  const asked: string[] = [];
  const retriever: Retriever = {
    async retrieve(q: RetrievalQuery) {
      asked.push(q.question);
      return { hadiths: (byQuery[q.question] ?? ["1", "2"]).map(hadith), steps: [] };
    },
  };
  return { retriever, asked };
}

const ask = (question: string, extra: Partial<AskRequest> = {}): AskRequest => ({
  question,
  language: "en",
  mode: "explain",
  depth: "concise",
  ...extra,
});

describe("routing", () => {
  it("answers small talk without sources, citations or a judge", async () => {
    const { llm, calls, writer } = fakeLlm({
      route: { route: "chat", depth: "as_asked", standalone: "what can you help me with?", queries: [] },
      prose: "I answer from six collections [1].",
    });
    const agent = createAgent({ llm, retriever: fakeRetriever().retriever, library: async () => "6 collections" });
    const res = await agent.answer(ask("what can you help me with?"), "c");

    expect(res.route).toBe("chat");
    expect(res.grounded).toBe(false);
    expect(res.citations).toEqual([]);
    expect(calls.some((c) => c.job === "reflection")).toBe(false);
    expect(writer().job).toBe("quick");
    expect(writer().system).toBe(CHAT_RULES);
    expect(String(writer().messages[0]!.content)).toContain("6 collections");
    // Nothing was retrieved, so no marker may survive.
    expect(res.answer).toBe("I answer from six collections .");
  });

  it("labels a general answer as unsourced and keeps it on the general rules", async () => {
    const { llm, writer } = fakeLlm({
      route: { route: "general", depth: "as_asked", standalone: "what is an isnad?", queries: [] },
    });
    const res = await createAgent({ llm, retriever: fakeRetriever().retriever }).answer(ask("what is an isnad?"), "c");
    expect(res.route).toBe("general");
    expect(res.grounded).toBe(false);
    expect(writer().system).toBe(GENERAL_RULES);
    expect(res.citations).toEqual([]);
  });

  it("searches the question and every phrasing, and cites what came back", async () => {
    const { llm, writer } = fakeLlm({
      route: {
        route: "evidence",
        depth: "as_asked",
        standalone: "does eating by mistake break a fast?",
        queries: ["forgetfulness while fasting", "eating forgetfully sawm"],
      },
    });
    const { retriever, asked } = fakeRetriever({
      "does eating by mistake break a fast?": ["1", "2"],
      "forgetfulness while fasting": ["3", "1"],
      "eating forgetfully sawm": ["4"],
    });
    const res = await createAgent({ llm, retriever }).answer(ask("does eating by mistake break a fast?"), "c");

    expect(asked.sort()).toEqual(
      ["does eating by mistake break a fast?", "eating forgetfully sawm", "forgetfulness while fasting"].sort(),
    );
    expect(res.route).toBe("evidence");
    expect(res.grounded).toBe(true);
    expect(res.citations.map((c) => (c.kind === "hadith" ? String(c.hadithId) : ""))).toEqual(["1", "3", "4", "2"]);
    expect(writer().system).toBe(GROUNDING_RULES);
    expect(writer().maxTokens).toBe(DEPTH_BUDGET.concise.maxTokens);
    expect(writer().effort).toBeNull();
    expect(res.answer).toBe("An answer [1] with a stray .");
  });

  it("falls back to searching when the router fails", async () => {
    const { llm } = fakeLlm({ route: null, routeThrows: true });
    const { retriever, asked } = fakeRetriever();
    const res = await createAgent({ llm, retriever }).answer(ask("is music allowed?"), "c");
    expect(res.route).toBe("evidence");
    expect(asked).toContain("is music allowed?");
  });

  it("falls back to searching when the router replies with nonsense", async () => {
    const { llm } = fakeLlm({ route: "I think this is chat" });
    const res = await createAgent({ llm, retriever: fakeRetriever().retriever }).answer(ask("hi"), "c");
    expect(res.route).toBe("evidence");
  });

  it("shows no citations when the judge finds none of them relevant", async () => {
    const { llm, writer } = fakeLlm({
      route: { route: "evidence", depth: "as_asked", standalone: "q", queries: [] },
      judge: "none",
    });
    const res = await createAgent({ llm, retriever: fakeRetriever().retriever }).answer(ask("q"), "c");
    expect(res.citations).toEqual([]);
    expect(res.grounded).toBe(false);
    expect(res.sufficiency).toBe("none");
    expect(String(writer().messages[0]!.content)).toContain("NO VERIFIED SOURCES");
  });
});

describe("depth", () => {
  it("lets the router upgrade one answer to detailed, which looks again", async () => {
    const { llm, writer } = fakeLlm({
      route: { route: "evidence", depth: "detailed", standalone: "explain zakat in detail", queries: [] },
    });
    let expanded = false;
    const expander: EvidenceExpander = {
      async expand(query, seeds) {
        expanded = true;
        expect(query.limit).toBe(DEPTH_BUDGET.detailed.evidence);
        return { hadiths: [...seeds, hadith("9")], steps: [{ from: "1", edge: "same kitab", to: "9", status: "verified" }] };
      },
    };
    const res = await createAgent({ llm, retriever: fakeRetriever().retriever, expander }).answer(
      ask("explain zakat in detail"),
      "c",
    );
    expect(expanded).toBe(true);
    expect(res.depth).toBe("detailed");
    expect(writer().maxTokens).toBe(DEPTH_BUDGET.detailed.maxTokens);
    expect(res.citations).toHaveLength(3);
    expect(res.traversal.some((t) => t.edge === "same kitab")).toBe(true);
  });

  it("never expands a concise answer", async () => {
    const { llm } = fakeLlm({ route: { route: "evidence", depth: "as_asked", standalone: "q", queries: [] } });
    const expander: EvidenceExpander = {
      expand: async () => {
        throw new Error("must not be called");
      },
    };
    await createAgent({ llm, retriever: fakeRetriever().retriever, expander }).answer(ask("q"), "c");
  });
});

describe("history", () => {
  it("gives the router the conversation and searches the standalone question", async () => {
    const { llm, calls } = fakeLlm({
      route: { route: "evidence", depth: "as_asked", standalone: "does fasting apply to travellers?", queries: [] },
    });
    const { retriever, asked } = fakeRetriever();
    await createAgent({
      llm,
      retriever,
      history: async () => [
        { role: "user", content: "what breaks a fast?" },
        { role: "assistant", content: "Eating deliberately [1]." },
      ],
    }).answer(ask("and for travellers?"), "c");

    expect(String(calls.find((c) => c.job === "route")!.messages[0]!.content)).toContain("what breaks a fast?");
    expect(asked).toContain("does fasting apply to travellers?");
  });
});

describe("streaming", () => {
  it("emits empty citations for small talk, then the reply", async () => {
    const { llm } = fakeLlm({
      route: { route: "chat", depth: "as_asked", standalone: "salam", queries: [] },
      prose: "Wa alaikum assalam.",
    });
    const events = [];
    for await (const e of createAgent({ llm, retriever: fakeRetriever().retriever }).answerStream(ask("salam"), "c")) {
      events.push(e);
    }
    expect(events.find((e) => e.type === "citations")).toEqual({ type: "citations", citations: [] });
    const done = events.find((e) => e.type === "done");
    expect(done?.type === "done" && done.response.route).toBe("chat");
  });
});

describe("parseDecision", () => {
  it("drops phrasings for a route that never searches, and caps them at three", () => {
    expect(parseDecision('{"route":"chat","depth":"as_asked","standalone":"hi","queries":["x"]}', "hi")?.queries).toEqual([]);
    const d = parseDecision(
      '```json\n{"route":"evidence","depth":"concise","standalone":"","queries":["a","a","b","c","d"]}\n```',
      "orig",
    );
    expect(d).toEqual({
      route: "evidence",
      depth: "concise",
      standalone: "orig",
      queries: ["a", "b", "c"],
      reason: "",
      fellBack: false,
    });
  });

  it("keeps the router's own reason for the trail", () => {
    const d = parseDecision(
      '{"route":"evidence","depth":"as_asked","standalone":"q","queries":[],"reason":"Asks what the hadith say about fasting."}',
      "q",
    );
    expect(d?.reason).toBe("Asks what the hadith say about fasting.");
  });

  it("refuses an unknown route rather than guessing one", () => {
    expect(parseDecision('{"route":"ruling","depth":"as_asked","standalone":"q","queries":[]}', "q")).toBeNull();
  });
});

describe("interleave", () => {
  it("gives each phrasing its best hit first and drops repeats", () => {
    const ids = interleave([[hadith("1"), hadith("2")], [hadith("2"), hadith("3")], []]).map((h) => h.hadithId);
    expect(ids).toEqual(["1", "2", "3"] as never);
  });
});

describe("quotation check (adr-018)", () => {
  const src = normaliseForQuote("Whoever forgets that he is fasting and eats or drinks should complete his fast.");

  it("accepts an exact or elided quotation, whatever the punctuation", () => {
    expect(unverifiedQuotes("It is reported: “Whoever forgets that he is fasting and eats or drinks” [1].", src)).toEqual([]);
    expect(unverifiedQuotes("“Whoever forgets that he is fasting … should complete his fast” [1]", src)).toEqual([]);
  });

  it("flags a smoothed quotation and ignores short phrases", () => {
    expect(unverifiedQuotes("“Anyone who eats by accident may simply continue fasting” [1]", src)).toHaveLength(1);
    expect(unverifiedQuotes("the so-called “forgetfulness exception”", src)).toEqual([]);
  });

  it("rewrites on the fallback model when a quotation is not in the sources", async () => {
    const { llm, calls } = fakeLlm({
      route: { route: "evidence", depth: "as_asked", standalone: "q", queries: [] },
      prose: "It says “this sentence is not in any source at all” [1].",
    });
    await createAgent({ llm, retriever: fakeRetriever().retriever }).answer(ask("q"), "c");
    const writes = calls.filter((c) => c.job === "generation");
    expect(writes).toHaveLength(2);
    expect(writes[1]!.useFallback).toBe(true);
  });
});

describe("second look on partial", () => {
  it("searches once more for a concise answer the judge calls partial, then re-judges", async () => {
    const { llm, calls } = fakeLlm({
      route: { route: "evidence", depth: "as_asked", standalone: "q", queries: [] },
      judge: "partial",
    });
    let options: unknown;
    const expander: EvidenceExpander = {
      async expand(_q, seeds, _tried, _u, opts) {
        options = opts;
        return { hadiths: [...seeds, hadith("7")], steps: [] };
      },
    };
    const res = await createAgent({ llm, retriever: fakeRetriever().retriever, expander }).answer(ask("q"), "c");
    expect(options).toEqual({ maxRounds: 1, traverse: false });
    expect(calls.filter((c) => c.job === "reflection")).toHaveLength(2);
    expect(res.citations).toHaveLength(3);
  });
});

describe("work trail (adr-020)", () => {
  const evidenceRoute = {
    route: "evidence",
    depth: "as_asked",
    standalone: "does eating by mistake break a fast?",
    queries: ["forgetfulness while fasting"],
    reason: "Asks what the hadith say about an act while fasting.",
  };

  it("streams each step live, in the order the work happened, before the citations", async () => {
    const { llm } = fakeLlm({ route: evidenceRoute, judge: "sufficient — [1] and [2] address eating by mistake." });
    const events = [];
    for await (const e of createAgent({ llm, retriever: fakeRetriever().retriever }).answerStream(ask("eating by mistake?"), "c")) {
      events.push(e);
    }
    const kinds = events.map((e) => (e.type === "step" ? `${e.step.kind}:${e.step.state}` : e.type));
    // Each step opens and closes before the next opens, and the trail is
    // complete up to judging before a single source card is sent.
    const firstCitations = kinds.indexOf("citations");
    expect(kinds.slice(0, firstCitations).filter((k) => k.includes(":"))).toEqual([
      "route:running",
      "route:done",
      "search:running",
      "search:done",
      "judge:running",
      "judge:done",
    ]);
    expect(kinds).toContain("write:done");
    expect(kinds).toContain("check:done");
  });

  it("fills steps with what actually happened, not canned text", async () => {
    const { llm } = fakeLlm({
      route: evidenceRoute,
      judge: "partial — [1] mentions fasting but not mistakes.",
      prose: "It is reported that “text one in full” [1].",
    });
    const res = await createAgent({ llm, retriever: fakeRetriever().retriever }).answer(ask("eating by mistake?"), "c");
    const byKind = Object.fromEntries(res.trail.map((s) => [s.kind, s]));
    expect(byKind.route!.detail).toContain("Asks what the hadith say about an act while fasting.");
    expect(byKind.search!.detail).toContain("Searched for “forgetfulness while fasting”");
    expect(byKind.search!.detail).toContain("Sahih Bukhari 1");
    expect(byKind.search!.title).toBe("Found 2 hadith that might help");
    expect(byKind.judge!.title).toBe("They answer part of your question");
    expect(byKind.judge!.detail).toEqual(["[1] mentions fasting but not mistakes."]);
    expect(res.trail.every((s) => s.state !== "running")).toBe(true);
  });

  it("names the model that really answered, including a fallback", async () => {
    const { llm: base } = fakeLlm({ route: evidenceRoute });
    const llm: LlmClient = {
      complete: async (req) => {
        req.onModel?.(req.job === "route" ? "z-ai/glm-5.3-flash" : "deepseek/deepseek-v4.1-flash");
        return base.complete(req);
      },
      stream: (req) => {
        req.onModel?.("z-ai/glm-5.4");
        return base.stream(req);
      },
    };
    const events = [];
    for await (const e of createAgent({ llm, retriever: fakeRetriever().retriever }).answerStream(ask("q"), "c")) events.push(e);
    const done = events.find((e) => e.type === "done");
    const trail = done?.type === "done" ? done.response.trail : [];
    expect(trail.find((s) => s.kind === "route")?.model).toBe("z-ai/glm-5.3-flash");
    expect(trail.find((s) => s.kind === "judge")?.model).toBe("deepseek/deepseek-v4.1-flash");
    expect(trail.find((s) => s.kind === "write")?.model).toBe("z-ai/glm-5.4");
  });

  it("says when the router failed instead of presenting the default as a decision", async () => {
    const { llm } = fakeLlm({ route: "", routeThrows: true });
    const res = await createAgent({ llm, retriever: fakeRetriever().retriever }).answer(ask("q"), "c");
    expect(res.trail[0]!.title).toContain("Not sure what kind of question");
  });

  it("shows no search or judge step for small talk", async () => {
    const { llm } = fakeLlm({ route: { route: "chat", depth: "as_asked", standalone: "salam", queries: [], reason: "A greeting." } });
    const res = await createAgent({ llm, retriever: fakeRetriever().retriever }).answer(ask("salam"), "c");
    expect(res.trail.map((s) => s.kind)).toEqual(["route", "write"]);
  });
});

describe("parseVerdict", () => {
  it("lets the word decide and keeps the sentence as the reason", () => {
    expect(parseVerdict("sufficient — [1] answers it.")).toEqual({ verdict: "sufficient", reason: "[1] answers it.", failed: false });
    expect(parseVerdict("**None**: nothing on travel.").verdict).toBe("none");
    expect(parseVerdict("none").reason).toBe("");
  });

  it("reads anything unrecognised as partial, never as sufficient", () => {
    expect(parseVerdict("I think they are sufficient").verdict).toBe("partial");
  });
});
