/**
 * Does search find the hadith it should? Old search against new, on the live
 * corpus (adr-028). Run by `.github/workflows/compare-models.yml` with mode
 * `search`.
 *
 * Each question has a narration any student of hadith would expect, described
 * by words its English translation must contain rather than by its number, so
 * the check does not depend on which numbering a book uses. That makes this a
 * test of finding well-known narrations and nothing more: it does not measure
 * whether the rest of the evidence is right, and nobody qualified has reviewed
 * it. The gold set (eval/gold) is still what settles quality.
 *
 *   raw        the question's own words, one search. What readers got when the
 *              router returned nothing.
 *   phrasings  the question and three phrasings, each searched and ranked on
 *              its own, then taken in turn. How evidence was gathered until
 *              adr-028, given the new planner's phrasings.
 *   new        plan, search by meaning and word, rank once, read each, look
 *              again.
 *   candidate  `new` with CANDIDATE_MODEL_PLAN, CANDIDATE_MODEL_REFLECTION or
 *              CANDIDATE_EFFORT, when any is set.
 *
 * Read-only. Spends a few tens of cents of model credit at most.
 */

import type { Language } from "@ilmi/contracts";
import {
  createLibrary,
  createOpenRouterEmbeddings,
  createReranker,
  createRetriever,
  createTrail,
  gatherEvidence,
  planSearch,
  type LlmClient,
  type RetrievedHadith,
} from "@ilmi/core";
import { loadEnv, type Env } from "../config/env.ts";
import { createContainer } from "../container.ts";

interface Case {
  q: string;
  language?: Language;
  /** The English text of an expected narration matches all of these. */
  expect?: RegExp[];
  /** The library holds nothing on it, so nothing should be accepted. */
  nothing?: true;
}

const NEIGHBOUR = [/neighbou?r/i, /inherit|heir/i];
const FORGOT = [/forg[eo]t/i, /fast/i, /eat|ate|drink|drank/i];
const MOTHER = [/mother/i, /compan|good treatment|deserv|dutiful|kind/i];
const TRUTH = [/truth/i, /lead|guide/i, /paradise|righteous|piety/i];
const ANGER = [/angry|anger/i, /(do not|don't) (become|get|be)/i];
const CONGREGATION = [/congregation/i, /twenty|degrees/i];

const CASES: Case[] = [
  { q: "Is there a hadith about being kind to neighbours?", expect: NEIGHBOUR },
  { q: "I ate something by mistake while fasting, is my fast broken?", expect: FORGOT },
  { q: "do my intentions matter?", expect: [/intention/i, /deed|action/i] },
  { q: "is smiling at people a good deed?", expect: [/smil|cheerful/i, /brother|charity/i] },
  { q: "I lose my temper a lot, what should I do?", expect: ANGER },
  { q: "who deserves my kindness most?", expect: MOTHER },
  { q: "is paradise at my mother's feet?", expect: [/feet|foot/i, /paradise/i] },
  { q: "what dua can I read for my sick mother?", expect: [/remove|take away/i, /heal|cure/i] },
  { q: "can I combine prayers when travelling?", expect: [/combin|together|join/i, /travel|journey|tabuk/i] },
  { q: "is it allowed to pray with shoes on?", expect: [/shoe|sandal/i, /pray/i] },
  { q: "I'm not sure if I passed gas, do I need to make wudu again?", expect: [/sound/i, /smell|odou?r/i] },
  { q: "why is lying so bad?", expect: TRUTH },
  { q: "what is the reward for studying religion?", expect: [/path|way/i, /knowledge/i, /paradise/i] },
  { q: "my brother and I stopped talking, does it matter?", expect: [/three (days|nights)|kinship|ties/i] },
  { q: "what is the best time of night to make dua?", expect: [/third/i, /night/i] },
  { q: "is cleanliness part of faith?", expect: [/half/i, /faith|iman/i] },
  { q: "what happens to someone who is cruel to animals?", expect: [/cat/i, /hell|fire|punish/i] },
  { q: "can a small kindness to an animal get you forgiven?", expect: [/dog/i, /thirst|water/i, /forg/i] },
  { q: "what counts as backbiting?", expect: [/backbit/i, /brother/i] },
  { q: "is it wrong to take interest on a loan?", expect: [/riba|usury|interest/i, /curse/i] },
  { q: "is music haram?", expect: [/musical|instrument|singing|flute/i] },
  { q: "do I have to shower before Friday prayer?", expect: [/friday/i, /bath|ghusl/i] },
  { q: "can my husband stop me from going to the mosque?", expect: [/mosque/i, /women|wife|female|maid/i, /prevent|stop|forbid|permission/i] },
  { q: "what do I say when someone sneezes?", expect: [/sneez/i, /mercy/i] },
  { q: "why do people fast on Mondays and Thursdays?", expect: [/monday/i, /thursday/i] },
  { q: "what is the benefit of fasting six days after Ramadan?", expect: [/shawwal/i, /six/i] },
  { q: "should I fast on the day of Arafah?", expect: [/arafa/i, /fast/i] },
  { q: "what happens if I die owing money?", expect: [/debt/i, /martyr|forgiv|soul|pray/i] },
  { q: "is any kind of envy allowed?", expect: [/env|jealous|wish/i, /two/i] },
  { q: "who is really strong?", expect: [/strong/i, /wrestl|anger/i] },
  { q: "is moving rubbish off the road worth anything?", expect: [/road|path|way/i, /remov|thorn|harm/i] },
  { q: "what is the reward for looking after an orphan?", expect: [/orphan/i, /paradise|finger/i] },
  { q: "Sahih Bukhari 6014", expect: NEIGHBOUR },
  { q: "پڑوسیوں کے ساتھ اچھے سلوک کی کیا اہمیت ہے؟", language: "ur", expect: NEIGHBOUR },
  { q: "کیا روزے میں بھول کر کھانے سے روزہ ٹوٹ جاتا ہے؟", language: "ur", expect: FORGOT },
  { q: "ماں کا حق کتنا ہے؟", language: "ur", expect: MOTHER },
  { q: "ما فضل صلاة الجماعة؟", language: "ar", expect: CONGREGATION },
  { q: "ماذا قال النبي عن الصدق؟", language: "ar", expect: TRUTH },
  { q: "كيف أتعامل مع الغضب؟", language: "ar", expect: ANGER },
  { q: "what is the ruling on cryptocurrency mining?", nothing: true },
  { q: "are NFTs halal?", nothing: true },
];

/** What the writer would be given for a concise answer. */
const LIMIT = 5;
/** Questions in flight at once. Enough to finish in a few minutes. */
const AT_ONCE = 4;

interface Outcome {
  hadiths: readonly RetrievedHadith[];
  sufficiency?: string;
}

function rank(c: Case, found: readonly RetrievedHadith[]): number {
  return 1 + found.findIndex((h) => c.expect?.every((re) => re.test(`${h.text.en ?? ""} ${h.isnadText ?? ""}`)));
}

async function main(env: Env) {
  const live = createContainer(env);
  const candidateEnv = {
    ...env,
    MODEL_PLAN: process.env["CANDIDATE_MODEL_PLAN"] || env.MODEL_PLAN,
    MODEL_REFLECTION: process.env["CANDIDATE_MODEL_REFLECTION"] || env.MODEL_REFLECTION,
  } as Env;
  // "none" turns thinking off for planning and reading in the candidate run.
  const effort = process.env["CANDIDATE_EFFORT"];
  if (effort && effort !== "none" && effort !== "low") throw new Error(`CANDIDATE_EFFORT must be none or low, got ${effort}`);
  const withCandidate = Boolean(
    process.env["CANDIDATE_MODEL_PLAN"] || process.env["CANDIDATE_MODEL_REFLECTION"] || effort,
  );
  const candidate = withCandidate ? createContainer(candidateEnv) : null;

  const embedder = createOpenRouterEmbeddings({ apiKey: env.OPENROUTER_API_KEY, model: env.EMBEDDING_MODEL });
  const reranker = createReranker({
    provider: env.RERANK_PROVIDER,
    apiKey: env.OPENROUTER_API_KEY,
    ...(env.RERANK_MODEL ? { model: env.RERANK_MODEL } : {}),
    appName: "Ilmi AI",
  });
  const shared = { db: live.db, vectors: live.vectors, ...(reranker ? { rerank: reranker } : {}) };
  const old = createRetriever({ ...shared, embed: async (text, role) => (await embedder.embed([text], { role }))[0]! });
  const library = createLibrary({ ...shared, embed: (texts) => embedder.embed(texts, { role: "query" }) });
  console.log(`SETUP ${JSON.stringify({ ranker: reranker?.name ?? "none", candidate: withCandidate, effort: effort || "as live" })}`);

  const nothing = { record: () => {} };
  const usd = { live: 0, candidate: 0 };
  const costed = (llm: LlmClient, whose: keyof typeof usd): LlmClient => ({
    complete: (req) =>
      llm.complete({
        ...req,
        ...(whose === "candidate" && effort ? { effort: effort === "none" ? null : ("low" as const) } : {}),
        onUsage: (u, served) => { usd[whose] += served.costUsd ?? 0; req.onUsage?.(u, served); },
      }),
    stream: (req) => llm.stream(req),
  });
  const liveLlm = costed(live.llm, "live");
  const candidateLlm = candidate ? costed(candidate.llm, "candidate") : null;
  /** Seconds each model call took, so a slow step can be told from a slow search. */
  const planSeconds: Record<string, number[]> = { new: [], candidate: [] };
  const timed = async <T>(into: number[], run: () => Promise<T>): Promise<T> => {
    const started = Date.now();
    try { return await run(); } finally { into.push((Date.now() - started) / 1000); }
  };

  const planned = (llm: LlmClient, c: Case) => planSearch(llm, c.q, c.language ?? "en", [], nothing);
  const fresh = async (llm: LlmClient, c: Case, plan: Awaited<ReturnType<typeof planned>>) => {
    const trail = createTrail(() => {});
    const found = await gatherEvidence(
      { llm, library, meter: nothing, trail },
      { question: c.q, language: c.language ?? "en", depth: "concise", plan, limit: LIMIT, maxRounds: 1 },
    );
    return { ...found, trail: trail.steps() };
  };

  const totals = new Map<string, { hits: number; first: number; seconds: number[]; errors: number; quiet: number }>();
  const score = async (name: string, c: Case, run: () => Promise<Outcome>) => {
    const t = totals.get(name) ?? { hits: 0, first: 0, seconds: [], errors: 0, quiet: 0 };
    totals.set(name, t);
    try {
      const out = await timed(t.seconds, run);
      const at = rank(c, out.hadiths);
      if (c.nothing) t.quiet += out.hadiths.length === 0 ? 1 : 0;
      else if (at > 0) {
        t.hits += 1;
        if (at === 1) t.first += 1;
      }
      return { found: c.nothing ? out.hadiths.length === 0 : at > 0, at, refs: out.hadiths.map((h) => h.reference), sufficiency: out.sufficiency };
    } catch (error) {
      t.errors += 1;
      return { found: false, error: String(error).slice(0, 200) };
    }
  };

  const queue = CASES.map((c, i) => [i, c] as const);
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [i, c] = next;
        const language = c.language ?? "en";
        const one = (question: string) => old.retrieve({ question, language, limit: LIMIT });
        const plan = await timed(planSeconds["new"]!, () => planned(liveLlm, c));
        let steps: unknown;
        const row = {
          raw: await score("raw", c, () => one(c.q)),
          phrasings: await score("phrasings", c, async () => {
            const lists = await Promise.all([c.q, ...(plan?.phrasings ?? []).slice(0, 3)].map(one));
            return { hadiths: takeInTurn(lists.map((l) => l.hadiths)).slice(0, LIMIT) };
          }),
          new: await score("new", c, async () => {
            const out = await fresh(liveLlm, c, plan);
            steps = out.trail.map((s) => `${s.state === "failed" ? "FAILED " : ""}${s.title} | ${s.detail.join(" | ")}`);
            return out;
          }),
        };
        const other = candidateLlm;
        const second = other
          ? await (async () => {
              const theirs = await timed(planSeconds["candidate"]!, () => planned(other, c));
              return { candidate: await score("candidate", c, () => fresh(other, c, theirs)) };
            })()
          : {};
        console.log(`CASE ${JSON.stringify({ n: i + 1, question: c.q, planned: plan !== null, ...row, ...second, steps })}`);
      }
    }),
  );

  const expected = CASES.filter((c) => c.expect).length;
  const silent = CASES.length - expected;
  for (const [name, t] of totals) {
    console.log(
      `SUMMARY ${JSON.stringify({
        search: name,
        found_expected: `${t.hits}/${expected}`,
        expected_first: `${t.first}/${expected}`,
        nothing_when_nothing: `${t.quiet}/${silent}`,
        seconds: spread(t.seconds),
        ...(planSeconds[name]?.length ? { plan_seconds: spread(planSeconds[name]!) } : {}),
        errors: t.errors,
      })}`,
    );
  }
  // Chat models only; embeddings and ranking are not reported per call.
  console.log(`COST ${usd.live.toFixed(4)} USD for planning and reading, live; ${usd.candidate.toFixed(4)} USD candidate`);
  await live.shutdown();
  await candidate?.shutdown();
}

/** Middle and slow end; an average hides the reader who waited longest. */
function spread(seconds: readonly number[]): { median: number; p90: number; max: number } {
  const s = [...seconds].sort((a, b) => a - b);
  const at = (q: number) => +(s[Math.min(s.length - 1, Math.floor(s.length * q))] ?? 0).toFixed(1);
  return { median: at(0.5), p90: at(0.9), max: at(1) };
}

/** First of each list, then second of each, without repeats: how phrasings
 *  used to be merged. */
function takeInTurn(lists: readonly (readonly RetrievedHadith[])[]): RetrievedHadith[] {
  const out = new Map<string, RetrievedHadith>();
  for (let i = 0; i < Math.max(0, ...lists.map((l) => l.length)); i += 1) {
    for (const l of lists) if (l[i] && !out.has(l[i]!.hadithId)) out.set(l[i]!.hadithId, l[i]!);
  }
  return [...out.values()];
}

await main(loadEnv());
process.exit(0);
