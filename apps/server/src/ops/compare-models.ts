/**
 * Side-by-side model comparison, run as a one-off ECS task against the live
 * corpus (adr-018). Triggered by `.github/workflows/compare-models.yml`;
 * everything it prints lands in that workflow's log.
 *
 *   COMPARE_MODE=list     OpenRouter's catalogue for the model families in
 *                         question: exact ids, prices, whether structured
 *                         output and reasoning are supported. Run this first
 *                         — model ids are guessable and frequently wrong.
 *   COMPARE_MODE=compare  The question set below through the full agent
 *                         twice: once on the live models (the task's own
 *                         MODEL_<JOB> settings, else the code defaults), once
 *                         with the CANDIDATE_MODEL_<JOB> overrides on top. Prints each pair
 *                         and a summary of cost, latency, routing and
 *                         quotation failures.
 *
 * Read-only: answers are not persisted and no conversation is opened. Spends
 * real model credit — about 60 answers per run.
 */

import { randomUUID } from "node:crypto";
import type { AskRequest, AskResponse } from "@ilmi/contracts";
import {
  defaultOpenRouterModel,
  normaliseForQuote,
  unverifiedQuotes,
  type Job,
  type LlmClient,
  type LlmRequest,
} from "@ilmi/core";
import { loadEnv, type Env } from "../config/env.ts";
import { createContainer } from "../container.ts";

const JOBS: Job[] = ["route", "quick", "plan", "reflection", "generation"];

/**
 * The set: what people actually send a hadith assistant, across all three
 * routes and languages. `expect` is the route a careful reader would pick;
 * it is what routing accuracy is scored against.
 */
const QUESTIONS: Array<Pick<AskRequest, "question" | "language" | "depth"> & { expect: "chat" | "general" | "evidence" }> = [
  { question: "what can you help me with?", language: "en", depth: "concise", expect: "chat" },
  { question: "Assalamu alaikum", language: "en", depth: "concise", expect: "chat" },
  { question: "thanks, that was helpful", language: "en", depth: "concise", expect: "chat" },
  { question: "which books do you have?", language: "en", depth: "concise", expect: "chat" },
  { question: "آپ کیا کر سکتے ہیں؟", language: "ur", depth: "concise", expect: "chat" },
  { question: "ما هي الكتب التي تجيب منها؟", language: "ar", depth: "concise", expect: "chat" },
  { question: "what does isnad mean?", language: "en", depth: "concise", expect: "general" },
  { question: "what is the difference between matn and isnad?", language: "en", depth: "concise", expect: "general" },
  { question: "how do I write a polite email asking for leave?", language: "en", depth: "concise", expect: "general" },
  { question: "what is the capital of Malaysia?", language: "en", depth: "concise", expect: "general" },
  { question: "how should I phrase a question to get a better answer from you?", language: "en", depth: "concise", expect: "general" },
  { question: "حدیث صحیح کا کیا مطلب ہے بطور اصطلاح؟", language: "ur", depth: "concise", expect: "general" },
  { question: "does eating by mistake break my fast?", language: "en", depth: "concise", expect: "evidence" },
  { question: "what did the Prophet say about kindness to parents?", language: "en", depth: "concise", expect: "evidence" },
  { question: "is it allowed to pray with shoes on?", language: "en", depth: "concise", expect: "evidence" },
  { question: "what breaks wudu?", language: "en", depth: "concise", expect: "evidence" },
  { question: "my mother is ill and I am worried, is there a dua for the sick?", language: "en", depth: "concise", expect: "evidence" },
  { question: "what is the reward for smiling at someone?", language: "en", depth: "concise", expect: "evidence" },
  { question: "can I combine prayers when travelling?", language: "en", depth: "concise", expect: "evidence" },
  { question: "what did the Prophet say about lying?", language: "en", depth: "concise", expect: "evidence" },
  { question: "is music haram?", language: "en", depth: "concise", expect: "evidence" },
  { question: "explain in detail what the hadith say about intentions", language: "en", depth: "detailed", expect: "evidence" },
  { question: "what do the narrations say about treating neighbours?", language: "en", depth: "detailed", expect: "evidence" },
  { question: "what is the virtue of fasting on Mondays and Thursdays?", language: "en", depth: "detailed", expect: "evidence" },
  { question: "والدین کے ساتھ حسن سلوک کے بارے میں کیا حدیث ہے؟", language: "ur", depth: "concise", expect: "evidence" },
  { question: "کیا روزے میں بھول کر کھانے سے روزہ ٹوٹ جاتا ہے؟", language: "ur", depth: "concise", expect: "evidence" },
  { question: "نماز جمعہ کی فضیلت کیا ہے؟", language: "ur", depth: "detailed", expect: "evidence" },
  { question: "ما فضل صلاة الجماعة؟", language: "ar", depth: "concise", expect: "evidence" },
  { question: "ماذا قال النبي عن الصدق؟", language: "ar", depth: "concise", expect: "evidence" },
  { question: "and what about drinking by mistake?", language: "en", depth: "concise", expect: "evidence" },
];

interface Call {
  job: Job;
  /** The model that really answered, after any fallback. */
  model: string;
  /** False when a fallback answered: that text says nothing about the candidate. */
  asConfigured: boolean;
  inputTokens: number;
  outputTokens: number;
  /** Billed, when OpenRouter reports it; else priced from the catalogue. */
  costUsd?: number | undefined;
}

/**
 * Records every model call against the model that served it.
 *
 * It used to record the configured model. In the 2026-12-12 comparison GLM 5.4
 * refused all 19 concise answers, Opus 5.5 wrote them, and they were read and
 * priced as GLM's, which is how GLM was chosen (adr-027).
 */
function metered(calls: Call[], overrides: Partial<Record<Job, string>>) {
  return (llm: LlmClient): LlmClient => {
    const configured = (job: Job) => overrides[job] ?? defaultOpenRouterModel(job);
    const wrap = (req: LlmRequest): LlmRequest => ({
      ...req,
      onUsage: (u, served) => {
        calls.push({
          job: req.job,
          model: served.model,
          asConfigured: served.model === configured(req.job),
          costUsd: served.costUsd,
          ...u,
        });
        req.onUsage?.(u, served);
      },
    });
    return {
      complete: (req) => llm.complete(wrap(req)),
      stream: (req) => llm.stream(wrap(req)),
    };
  };
}

interface Price {
  prompt: number;
  completion: number;
}

async function catalogue(apiKey: string): Promise<Array<Record<string, unknown>>> {
  const res = await fetch("https://openrouter.ai/api/v1/models", { headers: { Authorization: `Bearer ${apiKey}` } });
  const body = (await res.json()) as { data?: Array<Record<string, unknown>> };
  return body.data ?? [];
}

function priceMap(models: Array<Record<string, unknown>>): Map<string, Price> {
  const map = new Map<string, Price>();
  for (const m of models) {
    const p = m["pricing"] as { prompt?: string; completion?: string } | undefined;
    map.set(String(m["id"]), { prompt: Number(p?.prompt ?? 0), completion: Number(p?.completion ?? 0) });
  }
  return map;
}

async function list(env: Env) {
  const models = await catalogue(env.OPENROUTER_API_KEY);
  // Open-weight families only (adr-027).
  const wanted = /^(deepseek\/|moonshotai\/|z-ai\/|qwen\/|minimax\/|mistralai\/|xiaomi\/|stepfun\/|nvidia\/nemotron|google\/gemma|openai\/gpt-oss)/;
  const rows = models
    .filter((m) => wanted.test(String(m["id"])))
    .map((m) => {
      const p = m["pricing"] as { prompt?: string; completion?: string } | undefined;
      const params = (m["supported_parameters"] as string[] | undefined) ?? [];
      return {
        id: m["id"],
        in_per_M: +(Number(p?.prompt ?? 0) * 1e6).toFixed(3),
        out_per_M: +(Number(p?.completion ?? 0) * 1e6).toFixed(3),
        context: m["context_length"],
        structured: params.includes("structured_outputs") || params.includes("response_format"),
        reasoning: params.includes("reasoning"),
        created: m["created"],
      };
    })
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  for (const r of rows) console.log(`MODEL ${JSON.stringify(r)}`);
  console.log(`MODELS_LISTED ${rows.length}`);
}

function candidateOverrides(): Partial<Record<Job, string>> {
  const out: Partial<Record<Job, string>> = {};
  for (const job of JOBS) {
    const v = process.env[`CANDIDATE_MODEL_${job.toUpperCase()}`];
    if (v) out[job] = v;
  }
  return out;
}

const middle = (xs: readonly number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

async function compare(base: Env) {
  const candidate = candidateOverrides();
  const prices = priceMap(await catalogue(base.OPENROUTER_API_KEY));
  for (const [job, id] of Object.entries(candidate)) {
    if (!prices.has(id)) console.log(`WARN unknown model id for ${job}: ${id} (calls will use the job's fallback)`);
  }

  // The baseline is whatever the service runs now, so a run never spends on a
  // model nobody uses; the candidate changes only the jobs it names.
  const live: Partial<Record<Job, string>> = {};
  if (base.MODEL_ROUTE) live.route = base.MODEL_ROUTE;
  if (base.MODEL_QUICK) live.quick = base.MODEL_QUICK;
  if (base.MODEL_PLAN) live.plan = base.MODEL_PLAN;
  if (base.MODEL_REFLECTION) live.reflection = base.MODEL_REFLECTION;
  if (base.MODEL_GENERATION) live.generation = base.MODEL_GENERATION;
  const configs: Array<{ name: string; overrides: Partial<Record<Job, string>> }> = [
    { name: "live", overrides: live },
    { name: "candidate", overrides: { ...live, ...candidate } },
  ];
  const summary: Record<string, { cost: number; ms: number; steps: Record<string, number[]>; routedRight: number; quoteFails: number; errors: number; byJob: Record<string, number>; servedBy: Record<string, number> }> = {};

  // Side by side, so a run takes as long as one of them.
  await Promise.all(configs.map(async (config) => {
    const calls: Call[] = [];
    const env: Env = {
      ...base,
      MODEL_ROUTE: config.overrides.route,
      MODEL_QUICK: config.overrides.quick,
      MODEL_PLAN: config.overrides.plan,
      MODEL_REFLECTION: config.overrides.reflection,
      MODEL_GENERATION: config.overrides.generation,
    } as Env;
    const container = createContainer(env, { wrapLlm: metered(calls, config.overrides) });
    const s = (summary[config.name] = { cost: 0, ms: 0, steps: {} as Record<string, number[]>, routedRight: 0, quoteFails: 0, errors: 0, byJob: {} as Record<string, number>, servedBy: {} as Record<string, number> });

    let conversationId = randomUUID();
    for (const [i, q] of QUESTIONS.entries()) {
      // The last question is a follow-up, so it shares the previous one's
      // conversation; nothing is persisted, so history is empty either way
      // and the router has to cope with a bare "and what about…".
      if (i < QUESTIONS.length - 1) conversationId = randomUUID();
      const before = calls.length;
      const started = Date.now();
      let response: AskResponse | null = null;
      let error: string | null = null;
      try {
        response = await container.agent.answer({ ...q, mode: "explain" }, conversationId);
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        s.errors += 1;
      }
      const ms = Date.now() - started;
      const mine = calls.slice(before);
      const cost = mine.reduce((sum, c) => {
        const p = prices.get(c.model) ?? { prompt: 0, completion: 0 };
        const usd = c.costUsd ?? c.inputTokens * p.prompt + c.outputTokens * p.completion;
        s.byJob[c.job] = (s.byJob[c.job] ?? 0) + usd;
        const key = `${c.job}:${c.model}${c.asConfigured ? "" : " (FALLBACK)"}`;
        s.servedBy[key] = (s.servedBy[key] ?? 0) + 1;
        return sum + usd;
      }, 0);
      s.cost += cost;
      s.ms += ms;
      if (response?.route === q.expect) s.routedRight += 1;
      for (const step of response?.trail ?? []) {
        if (step.durationMs !== undefined) (s.steps[`${step.kind}:${response!.depth}`] ??= []).push(step.durationMs / 1000);
      }

      let badQuotes: string[] = [];
      if (response && response.citations.length > 0) {
        const src = normaliseForQuote(
          response.citations
            .flatMap((c) => (c.kind === "hadith" ? [c.text.ar, c.text.en, c.text.ur, c.isnadText] : []))
            .filter(Boolean)
            .join(" \n "),
        );
        badQuotes = unverifiedQuotes(response.answer, src);
        if (badQuotes.length) s.quoteFails += 1;
      }

      console.log(
        `ANSWER ${JSON.stringify({
          config: config.name,
          n: i + 1,
          question: q.question,
          expect: q.expect,
          route: response?.route,
          depth: response?.depth,
          sufficiency: response?.sufficiency,
          citations: response?.citations.map((c) => (c.kind === "hadith" ? c.reference : c.kind)),
          ms,
          cost_usd: +cost.toFixed(5),
          models: [...new Set(mine.map((c) => `${c.job}:${c.model}`))],
          bad_quotes: badQuotes,
          error,
          answer: response?.answer,
        })}`,
      );
    }
    await container.shutdown();
  }));

  for (const [name, s] of Object.entries(summary)) {
    console.log(
      `SUMMARY ${JSON.stringify({
        config: name,
        questions: QUESTIONS.length,
        total_cost_usd: +s.cost.toFixed(4),
        avg_cost_usd: +(s.cost / QUESTIONS.length).toFixed(5),
        avg_seconds: +(s.ms / QUESTIONS.length / 1000).toFixed(1),
        median_step_seconds: Object.fromEntries(Object.entries(s.steps).map(([k, v]) => [k, +middle(v).toFixed(1)])),
        routed_as_expected: `${s.routedRight}/${QUESTIONS.length}`,
        answers_with_unverified_quotes: s.quoteFails,
        errors: s.errors,
        cost_by_job_usd: Object.fromEntries(Object.entries(s.byJob).map(([k, v]) => [k, +v.toFixed(4)])),
        calls_served_by: s.servedBy,
      })}`,
    );
  }
}

const env = loadEnv();
const mode = process.env["COMPARE_MODE"] ?? "list";
await (mode === "compare" ? compare(env) : list(env));
process.exit(0);
