/**
 * What the router-first agent must and must not do (adr-017).
 *
 * The expensive failures are the asymmetric ones: an unsourced answer to a
 * religious question, or a citation marker on an answer that cites nothing.
 */

import { describe, expect, it } from "bun:test";
import type { AskRequest, AskResponse } from "@ilmi/contracts";
import type { LlmClient, LlmRequest } from "../llm/client.ts";
import type { Library, LibraryQuery, RetrievedHadith } from "../retrieval/index.ts";
import { DEPTH_BUDGET, createAgent, normaliseForQuote, strayWords, unverifiedQuotes } from "./agent.ts";
import { READ_PER_ROUND, parseReading } from "./evidence.ts";
import { parseDecision } from "./router.ts";
import { parsePlan } from "./search-plan.ts";
import { CHAT_RULES, GENERAL_RULES, GROUNDING_RULES } from "./types.ts";

function hadith(id: string): RetrievedHadith {
  return {
    hadithId: id as never,
    reference: `Sahih Bukhari ${id}`,
    collection: "Sahih Bukhari",
    grade: "sahih",
    gradeAssessed: false,
    text: { en: `text ${id}` },
    score: 1,
    via: { kind: "search", matched: "question" },
  } as RetrievedHadith;
}

const NO_SEARCHES = { phrasings: [], english_words: [], arabic_words: [], urdu_words: [] };

/** The plan a fake planner returns unless a test gives its own. */
const PLAN = {
  looking_for: "A hadith on forgetting while fasting",
  phrasings: ["forgetfulness while fasting"],
  english_words: ["forgets fasting"],
  arabic_words: ["نسي صائم"],
  urdu_words: [],
};

/** A reading that accepts these candidate numbers. */
const accepts = (direct: number[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ direct, related: [], verdict: "sufficient", reason: "They speak to it.", ...NO_SEARCHES, ...extra });

/** A model that answers per job and records every request. `read` may be a
 *  list, one reply per round. */
function fakeLlm(opts: { route: unknown; plan?: unknown; read?: string | string[]; prose?: string; routeThrows?: boolean }) {
  const calls: LlmRequest[] = [];
  let reads = 0;
  const reply = (req: LlmRequest) => {
    calls.push(req);
    if (req.job === "route") {
      if (opts.routeThrows) throw new Error("402 credits");
      return typeof opts.route === "string" ? opts.route : JSON.stringify(opts.route);
    }
    if (req.job === "plan") return typeof opts.plan === "string" ? opts.plan : JSON.stringify(opts.plan ?? PLAN);
    if (req.job === "reflection") {
      const all = Array.isArray(opts.read) ? opts.read : [opts.read ?? accepts([1, 2])];
      return all[Math.min(reads++, all.length - 1)]!;
    }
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

/** A library that returns one list per round and records what was asked. */
function fakeLibrary(...rounds: string[][]) {
  const asked: LibraryQuery[] = [];
  const library: Library = {
    async search(q) {
      const ids = rounds.length === 0 ? ["1", "2"] : (rounds[asked.length] ?? []);
      asked.push(q);
      return { hadiths: ids.map(hadith), considered: ids.length, ranked: true };
    },
  };
  return { library, asked };
}

/** Hadith ids an answer cites, in order. */
const cited = (res: AskResponse) => res.citations.map((c) => (c.kind === "hadith" ? String(c.hadithId) : ""));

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
      route: { route: "chat", depth: "as_asked", standalone: "what can you help me with?" },
      prose: "I answer from six collections [1].",
    });
    const agent = createAgent({ llm, library: fakeLibrary().library, describeLibrary: async () => "6 collections" });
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
      route: { route: "general", depth: "as_asked", standalone: "what is an isnad?" },
    });
    const res = await createAgent({ llm, library: fakeLibrary().library }).answer(ask("what is an isnad?"), "c");
    expect(res.route).toBe("general");
    expect(res.grounded).toBe(false);
    expect(writer().system).toBe(GENERAL_RULES);
    expect(res.citations).toEqual([]);
  });

  it("searches the question and everything planned, and cites only what was accepted", async () => {
    const { llm, writer } = fakeLlm({
      route: { route: "evidence", depth: "as_asked", standalone: "does eating by mistake break a fast?" },
      read: accepts([3, 1]),
    });
    const { library, asked } = fakeLibrary(["1", "2", "3"]);
    const res = await createAgent({ llm, library }).answer(ask("does eating by mistake break a fast?"), "c");

    expect(asked).toHaveLength(1);
    expect(asked[0]!.phrasings).toEqual(["does eating by mistake break a fast?", "forgetfulness while fasting"]);
    expect(asked[0]!.words).toEqual([
      { language: "en", words: "forgets fasting" },
      { language: "ar", words: "نسي صائم" },
    ]);
    expect(res.grounded).toBe(true);
    // Strongest first, and the one that was read and rejected is not cited.
    expect(cited(res)).toEqual(["3", "1"]);
    expect(writer().system).toBe(GROUNDING_RULES);
    expect(String(writer().messages[0]!.content)).not.toContain("text 2");
    expect(writer().maxTokens).toBe(DEPTH_BUDGET.concise.maxTokens);
    expect(writer().effort).toBeNull();
    expect(res.answer).toBe("An answer [1] with a stray .");
  });

  it("searches with the question alone when the plan fails", async () => {
    const { llm } = fakeLlm({ route: { route: "evidence", depth: "as_asked", standalone: "q" }, plan: "sorry, no" });
    const { library, asked } = fakeLibrary();
    const res = await createAgent({ llm, library }).answer(ask("q"), "c");
    expect(asked[0]!.phrasings).toEqual(["q"]);
    expect(res.citations).toHaveLength(2);
    expect(res.trail.find((s) => s.title.startsWith("Could not plan"))?.state).toBe("failed");
  });

  it("looks a reference up by number", async () => {
    const { llm } = fakeLlm({ route: { route: "evidence", depth: "as_asked", standalone: "What is Sahih Bukhari 6014?" } });
    const { library, asked } = fakeLibrary();
    await createAgent({ llm, library }).answer(ask("What is Sahih Bukhari 6014?"), "c");
    expect(asked[0]!.references).toEqual([{ collection: "bukhari", number: "6014" }]);
  });

  it("falls back to searching when the router fails", async () => {
    const { llm } = fakeLlm({ route: null, routeThrows: true });
    const { library, asked } = fakeLibrary();
    const res = await createAgent({ llm, library }).answer(ask("is music allowed?"), "c");
    expect(res.route).toBe("evidence");
    expect(asked[0]!.phrasings).toContain("is music allowed?");
  });

  it("falls back to searching when the router replies with nonsense", async () => {
    const { llm } = fakeLlm({ route: "I think this is chat" });
    const res = await createAgent({ llm, library: fakeLibrary().library }).answer(ask("hi"), "c");
    expect(res.route).toBe("evidence");
  });

  it("shows no citations when none of them answers", async () => {
    const { llm, writer } = fakeLlm({
      route: { route: "evidence", depth: "as_asked", standalone: "q" },
      read: accepts([], { verdict: "none" }),
    });
    const res = await createAgent({ llm, library: fakeLibrary().library }).answer(ask("q"), "c");
    expect(res.citations).toEqual([]);
    expect(res.grounded).toBe(false);
    expect(res.sufficiency).toBe("none");
    expect(String(writer().messages[0]!.content)).toContain("NO VERIFIED SOURCES");
  });
});

describe("depth", () => {
  it("lets the router upgrade one answer to detailed, which reads and keeps more", async () => {
    const { llm, writer } = fakeLlm({
      route: { route: "evidence", depth: "detailed", standalone: "explain zakat in detail" },
      read: accepts([1], { related: [2] }),
    });
    const { library, asked } = fakeLibrary();
    const res = await createAgent({ llm, library }).answer(ask("explain zakat in detail"), "c");
    expect(asked[0]!.limit).toBe(READ_PER_ROUND.detailed);
    expect(res.depth).toBe("detailed");
    expect(writer().maxTokens).toBe(DEPTH_BUDGET.detailed.maxTokens);
    expect(cited(res)).toEqual(["1", "2"]);
  });
});

describe("history", () => {
  it("gives the router the conversation and searches the standalone question", async () => {
    const { llm, calls } = fakeLlm({
      route: { route: "evidence", depth: "as_asked", standalone: "does fasting apply to travellers?" },
    });
    const { library, asked } = fakeLibrary();
    await createAgent({
      llm,
      library,
      history: async () => [
        { role: "user", content: "what breaks a fast?" },
        { role: "assistant", content: "Eating deliberately [1]." },
      ],
    }).answer(ask("and for travellers?"), "c");

    expect(String(calls.find((c) => c.job === "route")!.messages[0]!.content)).toContain("what breaks a fast?");
    expect(asked[0]!.phrasings).toContain("does fasting apply to travellers?");
  });
});

describe("streaming", () => {
  it("emits empty citations for small talk, then the reply", async () => {
    const { llm } = fakeLlm({
      route: { route: "chat", depth: "as_asked", standalone: "salam" },
      prose: "Wa alaikum assalam.",
    });
    const events = [];
    for await (const e of createAgent({ llm, library: fakeLibrary().library }).answerStream(ask("salam"), "c")) {
      events.push(e);
    }
    expect(events.find((e) => e.type === "citations")).toEqual({ type: "citations", citations: [] });
    const done = events.find((e) => e.type === "done");
    expect(done?.type === "done" && done.response.route).toBe("chat");
  });
});

describe("parseDecision", () => {
  it("falls back to the question when no standalone form came", () => {
    expect(parseDecision('```json\n{"route":"evidence","depth":"concise","standalone":""}\n```', "orig")).toEqual({
      route: "evidence",
      depth: "concise",
      standalone: "orig",
      reason: "",
      fellBack: false,
    });
  });

  it("keeps the router's own reason for the trail", () => {
    const d = parseDecision(
      '{"route":"evidence","depth":"as_asked","standalone":"q","reason":"Asks what the hadith say about fasting."}',
      "q",
    );
    expect(d?.reason).toBe("Asks what the hadith say about fasting.");
  });

  it("refuses an unknown route rather than guessing one", () => {
    expect(parseDecision('{"route":"ruling","depth":"as_asked","standalone":"q"}', "q")).toBeNull();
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

  it("reads Urdu quotation marks, which open with ” and close with “", () => {
    const ur = normaliseForQuote("تمہاری ماں، پھر تمہاری ماں، پھر تمہارا باپ اور جو تمہارے قریب ہو");
    const answer = "آپ نے تین بار فرمایا: ”تمہاری ماں“، اور چوتھی بار فرمایا: ”پھر تمہارا باپ اور جو تمہارے قریب ہو“ [3]۔ ایک اور روایت میں ماں کا ذکر دو بار آیا ہے: ”تمہاری ماں“";
    expect(unverifiedQuotes(answer, ur)).toEqual([]);
    expect(unverifiedQuotes("آپ نے فرمایا: ”یہ الفاظ کسی حدیث میں نہیں ہیں“", ur)).toHaveLength(1);
  });

  it("keeps the first answer when the rewrite quotes no better", async () => {
    const { llm, calls } = fakeLlm({
      route: { route: "evidence", depth: "as_asked", standalone: "q" },
      prose: "It says “this sentence is not in any source at all” [1].",
    });
    const once = llm.complete;
    llm.complete = async (req) =>
      req.useFallback
        ? (await once(req), "I need to respond. “This one is not in the sources” and “neither is this other one here”.")
        : once(req);
    const res = await createAgent({ llm, library: fakeLibrary().library }).answer(ask("q"), "c");
    expect(res.answer).toStartWith("It says");
    expect(String(calls.at(-1)!.messages.at(-1)!.content)).toContain("this sentence is not in any source at all");
  });

  it("rewrites on the fallback model when a quotation is not in the sources", async () => {
    const { llm, calls } = fakeLlm({
      route: { route: "evidence", depth: "as_asked", standalone: "q" },
      prose: "It says “this sentence is not in any source at all” [1].",
    });
    await createAgent({ llm, library: fakeLibrary().library }).answer(ask("q"), "c");
    const writes = calls.filter((c) => c.job === "generation");
    expect(writes).toHaveLength(2);
    expect(writes[1]!.useFallback).toBe(true);
  });
});

describe("stray words", () => {
  const src = normaliseForQuote("جو روزے میں بھول کر کھا لے وہ اپنا روزہ پورا کرے");

  it("finds a word from another language in an Urdu answer", () => {
    // All three are from real answers on 2026-12-26.
    expect(strayWords("کے بارے میں م предостав کردہ احادیث میں ہے [1]", "نماز", src)).toEqual(["предостав"]);
    expect(strayWords("رperPageوالدین کے ساتھ حسن سلوک", "والدین", src)).toEqual(["رperPageوالدین"]);
    expect(strayWords("یہ حدیث کی qualità کو ظاہر کرتا ہے", "صحیح کا مطلب؟", "")).toEqual(["qualità"]);
  });

  it("leaves names, the question's own words and other languages' answers alone", () => {
    expect(strayWords("جو بھول کر کھائے وہ روزہ پورا کرے [1] (Sahih Bukhari 1933)", "روزہ", src)).toEqual([]);
    expect(strayWords("لفظ hadith کا مطلب بات ہے، یہ یاد رکھیں", "hadith کیا ہے؟", src)).toEqual([]);
    expect(strayWords("It is reported: “بھول کر کھا لے” [1], so the fast stands.", "q", src)).toEqual([]);
    // An unsourced answer may hold an English email asked for in Urdu.
    expect(strayWords("یہ لکھیں اور بھیج دیں، شکریہ کے ساتھ: please grant me leave", "ای میل", "")).toEqual([]);
  });

  const urdu = "جو بھول کر کھا لے اس کا روزہ предостав نہیں ٹوٹتا";
  const repairing = async (route: string, second: string) => {
    const { llm, calls } = fakeLlm({ route: { route, depth: "as_asked", standalone: "q" }, prose: urdu });
    const once = llm.complete;
    llm.complete = async (req) => (req.useFallback ? (await once(req), second) : once(req));
    const res = await createAgent({ llm, library: fakeLibrary().library }).answer(ask("روزہ؟", { language: "ur" }), "c");
    return { res, calls };
  };

  it("has the backup write the answer again, on any route", async () => {
    for (const route of ["evidence", "general"]) {
      const { res, calls } = await repairing(route, "جو بھول کر کھا لے اس کا روزہ نہیں ٹوٹتا");
      expect(res.answer).toBe("جو بھول کر کھا لے اس کا روزہ نہیں ٹوٹتا");
      expect(String(calls.at(-1)!.messages.at(-1)!.content)).toContain("предостав");
      expect(res.trail.at(-1)!.title).toBe("Fixed a word that was out of place");
    }
  });

  it("never puts an English rewrite in place of an Urdu answer, and does not think over it", async () => {
    const { res, calls } = await repairing("evidence", "Whoever eats forgetfully has not broken the fast.");
    expect(res.answer).toBe(urdu);
    expect(calls.at(-1)!.effort).toBeNull();
  });

  it("does not trade a sound quote for a clean word", async () => {
    const { res } = await repairing("evidence", "حدیث میں ہے: ”یہ الفاظ کسی بھی حدیث میں نہیں ہیں“");
    expect(res.answer).toBe(urdu);
    expect(res.trail.at(-1)!.title).toBe("A word in this answer may be out of place");
  });
});

describe("looking again", () => {
  const evidence = { route: "evidence", depth: "as_asked", standalone: "q" };
  const more = { ...NO_SEARCHES, phrasings: ["what is still missing"], arabic_words: ["ناسيا"] };

  it("searches for what is missing, beside what it accepted, and never rereads", async () => {
    const { llm, calls } = fakeLlm({
      route: evidence,
      read: [accepts([2], { verdict: "partial", ...more }), accepts([1])],
    });
    const { library, asked } = fakeLibrary(["1", "2"], ["7"]);
    const res = await createAgent({ llm, library }).answer(ask("q"), "c");
    expect(asked).toHaveLength(2);
    expect(asked[1]!.phrasings).toEqual(["what is still missing"]);
    expect(asked[1]!.beside).toEqual(["2"]);
    expect(asked[1]!.exclude).toEqual(["1", "2"]);
    expect(cited(res)).toEqual(["2", "7"]);
    expect(res.sufficiency).toBe("sufficient");
    // The second reading knows what the first accepted.
    expect(String(calls.filter((c) => c.job === "reflection")[1]!.messages[0]!.content)).toContain("Already accepted:\n- text 2");
  });

  it("keeps what it accepted when a second look finds nothing more", async () => {
    const { llm } = fakeLlm({ route: evidence, read: [accepts([1, 2], { verdict: "partial", ...more }), accepts([], { verdict: "none" })] });
    const { library } = fakeLibrary(["1", "2"], ["9"]);
    const res = await createAgent({ llm, library }).answer(ask("q"), "c");
    expect(cited(res)).toEqual(["1", "2"]);
    expect(res.sufficiency).toBe("partial");
  });

  it("looks again when the first search found nothing useful", async () => {
    const { llm } = fakeLlm({ route: evidence, read: [accepts([], { verdict: "none", ...more }), accepts([1])] });
    const { library } = fakeLibrary(["1"], ["8"]);
    const res = await createAgent({ llm, library }).answer(ask("q"), "c");
    expect(cited(res)).toEqual(["8"]);
  });

  it("stops after one extra round for a concise answer, and after the set number for a detailed one", async () => {
    let n = 0;
    const never = () => accepts([], { verdict: "partial", related: [1], ...NO_SEARCHES, phrasings: [`another way ${n++}`] });
    const read = Array.from({ length: 9 }, never);
    const lists = Array.from({ length: 9 }, (_, i) => [`h${i}`]);
    const concise = fakeLibrary(...lists);
    await createAgent({ llm: fakeLlm({ route: evidence, read }).llm, library: concise.library }).answer(ask("q"), "c");
    expect(concise.asked).toHaveLength(2);
    const detailed = fakeLibrary(...lists);
    await createAgent({ llm: fakeLlm({ route: { ...evidence, depth: "detailed" }, read }).llm, library: detailed.library, detailedRounds: 3 }).answer(ask("q"), "c");
    expect(detailed.asked).toHaveLength(4);
  });

  it("does not repeat a search that was already tried", async () => {
    const { llm } = fakeLlm({
      route: evidence,
      read: accepts([1], { verdict: "partial", ...NO_SEARCHES, phrasings: ["Forgetfulness while fasting"] }),
    });
    const { library, asked } = fakeLibrary(["1"], ["2"]);
    await createAgent({ llm, library }).answer(ask("q"), "c");
    expect(asked).toHaveLength(1);
  });

  it("never calls it a full answer when nothing was accepted directly", async () => {
    const { llm } = fakeLlm({ route: evidence, read: accepts([], { related: [1], verdict: "sufficient" }) });
    const res = await createAgent({ llm, library: fakeLibrary().library }).answer(ask("q"), "c");
    expect(res.sufficiency).toBe("partial");
  });

  it("treats unreadable verdicts as a partial answer, not as a full one", async () => {
    const { llm } = fakeLlm({ route: evidence, read: "sufficient, I think" });
    const res = await createAgent({ llm, library: fakeLibrary().library }).answer(ask("q"), "c");
    expect(res.sufficiency).toBe("partial");
    expect(res.trail.find((s) => s.kind === "judge")?.state).toBe("failed");
  });

  it("keeps the first round when the second search fails, but reports a first one that fails", async () => {
    const { llm } = fakeLlm({ route: evidence, read: accepts([1], { verdict: "partial", ...more }) });
    let n = 0;
    const flaky: Library = {
      async search() {
        if (n++ > 0) throw new Error("down");
        return { hadiths: [hadith("1")], considered: 1, ranked: true };
      },
    };
    expect(cited(await createAgent({ llm, library: flaky }).answer(ask("q"), "c"))).toEqual(["1"]);
    await expect(createAgent({ llm, library: flaky }).answer(ask("q"), "c")).rejects.toThrow("down");
  });

  it("ignores a number that names no candidate", () => {
    expect(parseReading(accepts([1, 9, 0, 1]), [hadith("a")])?.direct.map((h) => String(h.hadithId))).toEqual(["a"]);
  });
});

describe("the search plan", () => {
  it("drops sentences from memory, operators and repeats", () => {
    const plan = parsePlan(JSON.stringify({
      ...PLAN,
      phrasings: ["Kind to neighbours", "kind to  neighbours", ""],
      english_words: ["\"neighbor\" & inherit", "Gabriel kept urging me about the neighbor"],
    }));
    expect(plan?.phrasings).toEqual(["Kind to neighbours"]);
    expect(plan?.words.filter((w) => w.language === "en")).toEqual([{ language: "en", words: "neighbor inherit" }]);
  });

  it("is no plan when it asks for nothing", () => {
    expect(parsePlan(JSON.stringify({ looking_for: "", ...NO_SEARCHES }))).toBeNull();
    expect(parsePlan("I cannot help with that")).toBeNull();
  });
});

describe("work trail (adr-020)", () => {
  const evidenceRoute = {
    route: "evidence",
    depth: "as_asked",
    standalone: "does eating by mistake break a fast?",
    reason: "Asks what the hadith say about an act while fasting.",
  };

  it("streams each step live, in the order the work happened, before the citations", async () => {
    const { llm } = fakeLlm({ route: evidenceRoute });
    const events = [];
    for await (const e of createAgent({ llm, library: fakeLibrary().library }).answerStream(ask("eating by mistake?"), "c")) {
      events.push(e);
    }
    const kinds = events.map((e) => (e.type === "step" ? `${e.step.kind}:${e.step.state}` : e.type));
    // Each step opens and closes before the next opens, and the trail is
    // complete up to judging before a single source card is sent.
    const firstCitations = kinds.indexOf("citations");
    expect(kinds.slice(0, firstCitations).filter((k) => k.includes(":"))).toEqual([
      "route:running",
      "route:done",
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
      read: accepts([1], { verdict: "partial", reason: "It mentions fasting but not mistakes." }),
      prose: "It is reported that “text one in full” [1].",
    });
    const res = await createAgent({ llm, library: fakeLibrary().library }).answer(ask("eating by mistake?"), "c");
    const byKind = Object.fromEntries(res.trail.map((s) => [s.kind, s]));
    expect(res.trail[0]!.detail).toContain("Asks what the hadith say about an act while fasting.");
    expect(byKind.route!.detail).toEqual(["A hadith on forgetting while fasting"]);
    expect(byKind.search!.detail).toEqual([
      "By meaning: “does eating by mistake break a fast?”, “forgetfulness while fasting”",
      "By word: forgets fasting, نسي صائم",
    ]);
    expect(byKind.search!.title).toBe("Compared 2 hadith and picked the 2 closest");
    expect(byKind.judge!.title).toBe("1 of 2 answer your question");
    expect(byKind.judge!.detail).toEqual(["It mentions fasting but not mistakes.", "Sahih Bukhari 1"]);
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
    for await (const e of createAgent({ llm, library: fakeLibrary().library }).answerStream(ask("q"), "c")) events.push(e);
    const done = events.find((e) => e.type === "done");
    const trail = done?.type === "done" ? done.response.trail : [];
    expect(trail.find((s) => s.kind === "route")?.model).toBe("z-ai/glm-5.3-flash");
    expect(trail.find((s) => s.kind === "judge")?.model).toBe("deepseek/deepseek-v4.1-flash");
    expect(trail.find((s) => s.kind === "write")?.model).toBe("z-ai/glm-5.4");
  });

  it("says when the router failed instead of presenting the default as a decision", async () => {
    const { llm } = fakeLlm({ route: "", routeThrows: true });
    const res = await createAgent({ llm, library: fakeLibrary().library }).answer(ask("q"), "c");
    expect(res.trail[0]!.title).toContain("Not sure what kind of question");
  });

  it("shows no search or judge step for small talk", async () => {
    const { llm } = fakeLlm({ route: { route: "chat", depth: "as_asked", standalone: "salam", reason: "A greeting." } });
    const res = await createAgent({ llm, library: fakeLibrary().library }).answer(ask("salam"), "c");
    expect(res.trail.map((s) => s.kind)).toEqual(["route", "write"]);
  });
});
