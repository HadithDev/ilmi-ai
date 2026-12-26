/**
 * Per-job models (adr-018, adr-027): what is sent, and what happens when a
 * model fails. Every default and every fallback is open-weight.
 */

import { describe, expect, it } from "bun:test";
import { createOpenRouterLlmClient } from "./openrouter.ts";
import { JOB_CONFIG, type Job } from "./models.ts";

function fakeFetch(statusFor: (model: string) => number) {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = (async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    bodies.push(body);
    const status = statusFor(String(body["model"]));
    if (status !== 200) return new Response("bad model", { status });
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  }) as unknown as typeof fetch;
  return { fetchImpl, bodies };
}

describe("model overrides", () => {
  it("sends the override, with thinking off and structured output required", async () => {
    const { fetchImpl, bodies } = fakeFetch(() => 200);
    const llm = createOpenRouterLlmClient({ apiKey: "k", fetchImpl, models: { route: "vendor/open-model" } });
    await llm.complete({
      job: "route",
      system: "s",
      messages: [{ role: "user", content: "m" }],
      effort: null,
      responseSchema: { name: "x", schema: {} },
    });
    expect(bodies[0]!["model"]).toBe("vendor/open-model");
    expect(bodies[0]!["reasoning"]).toEqual({ enabled: false });
    expect(bodies[0]!["provider"]).toEqual({ require_parameters: true });
  });

  it("falls back once to the job's open fallback when the model is refused", async () => {
    const { fetchImpl, bodies } = fakeFetch((m) => (m === "vendor/typo" ? 400 : 200));
    const llm = createOpenRouterLlmClient({ apiKey: "k", fetchImpl, models: { generation: "vendor/typo" } });
    expect(await llm.complete({ job: "generation", system: "s", messages: [] })).toBe("ok");
    expect(bodies.map((b) => b["model"])).toEqual(["vendor/typo", "deepseek/deepseek-v4-pro"]);
  });

  it("keeps structured output required on the fallback too", async () => {
    const { fetchImpl, bodies } = fakeFetch((m) => (m === "z-ai/glm-5.3-flash" ? 503 : 200));
    const llm = createOpenRouterLlmClient({ apiKey: "k", fetchImpl });
    await llm.complete({ job: "route", system: "s", messages: [], effort: null, responseSchema: { name: "x", schema: {} } });
    expect(bodies.map((b) => b["model"])).toEqual(["z-ai/glm-5.3-flash", "deepseek/deepseek-v4.1-flash"]);
    expect(bodies[1]!["provider"]).toEqual({ require_parameters: true });
    expect(bodies[1]!["reasoning"]).toEqual({ enabled: false });
  });

  it("does not retry when the account is out of credit", async () => {
    const { fetchImpl, bodies } = fakeFetch(() => 402);
    const llm = createOpenRouterLlmClient({ apiKey: "k", fetchImpl, models: { generation: "vendor/open" } });
    await expect(llm.complete({ job: "generation", system: "s", messages: [] })).rejects.toThrow("402");
    expect(bodies).toHaveLength(1);
  });

  it("uses the fallback when asked to, override or not", async () => {
    const { fetchImpl, bodies } = fakeFetch(() => 200);
    const llm = createOpenRouterLlmClient({ apiKey: "k", fetchImpl, models: { generation: "vendor/open" } });
    await llm.complete({ job: "generation", system: "s", messages: [], useFallback: true });
    expect(bodies[0]!["model"]).toBe("deepseek/deepseek-v4-pro");
  });

  it("goes back to the primary when the fallback asked for fails", async () => {
    const { fetchImpl, bodies } = fakeFetch((m) => (m === "deepseek/deepseek-v4-pro" ? 503 : 200));
    const llm = createOpenRouterLlmClient({ apiKey: "k", fetchImpl });
    await llm.complete({ job: "generation", system: "s", messages: [], useFallback: true });
    expect(bodies.map((b) => b["model"])).toEqual(["deepseek/deepseek-v4-pro", "z-ai/glm-5.4"]);
  });

  it("backs an override that names the job's own fallback with the default", async () => {
    const { fetchImpl, bodies } = fakeFetch((m) => (m === "deepseek/deepseek-v4-pro" ? 503 : 200));
    const llm = createOpenRouterLlmClient({ apiKey: "k", fetchImpl, models: { generation: "deepseek/deepseek-v4-pro" } });
    await llm.complete({ job: "generation", system: "s", messages: [] });
    expect(bodies.map((b) => b["model"])).toEqual(["deepseek/deepseek-v4-pro", "z-ai/glm-5.4"]);
  });

  it("reports the model that served, not the one configured", async () => {
    const { fetchImpl } = fakeFetch((m) => (m === "z-ai/glm-5.4" ? 503 : 200));
    const llm = createOpenRouterLlmClient({ apiKey: "k", fetchImpl });
    const served: string[] = [];
    await llm.complete({ job: "generation", system: "s", messages: [], onUsage: (_u, s) => served.push(s.model) });
    expect(served).toEqual(["deepseek/deepseek-v4-pro"]);
  });
});

describe("models that cannot stop reasoning", () => {
  // The live bug of 2026-12-13 to 2026-12-26: every concise answer was refused
  // by GLM 5.4 and written, and billed, by the fallback.
  it("asks GLM 5.4 for low effort and room to think, never for none", async () => {
    const { fetchImpl, bodies } = fakeFetch(() => 200);
    const llm = createOpenRouterLlmClient({ apiKey: "k", fetchImpl });
    await llm.complete({ job: "generation", system: "s", messages: [], effort: null, maxTokens: 1_500 });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!["model"]).toBe("z-ai/glm-5.4");
    expect(bodies[0]!["reasoning"]).toEqual({ effort: "low" });
    expect(bodies[0]!["max_tokens"]).toBe(3_500);
    // Text people read is written below the models' default of 1.
    expect(bodies[0]!["temperature"]).toBe(0.3);
  });

  it("learns it from the refusal, and stays on the same model", async () => {
    const seen: { model: unknown; reasoning: unknown }[] = [];
    const fetchImpl = (async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { model: string; reasoning: { enabled?: boolean } };
      seen.push({ model: body.model, reasoning: body.reasoning });
      if (body.reasoning.enabled === false)
        return new Response("Reasoning is mandatory for this endpoint and cannot be disabled.", { status: 400 });
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
    }) as unknown as typeof fetch;
    const llm = createOpenRouterLlmClient({ apiKey: "k", fetchImpl, models: { quick: "vendor/thinker" } });
    await llm.complete({ job: "quick", system: "s", messages: [] });
    await llm.complete({ job: "quick", system: "s", messages: [] });
    expect(seen.map((s) => s.model)).toEqual(["vendor/thinker", "vendor/thinker", "vendor/thinker"]);
    expect(seen.map((s) => s.reasoning)).toEqual([{ enabled: false }, { effort: "low" }, { effort: "low" }]);
  });

  it("treats an empty reply as a failure and falls back", async () => {
    const fetchImpl = (async (_url: string, init: { body: string }) => {
      const { model } = JSON.parse(init.body) as { model: string };
      return new Response(JSON.stringify({ choices: [{ message: { content: model === "z-ai/glm-5.3-flash" ? "" : "ok" } }] }));
    }) as unknown as typeof fetch;
    const llm = createOpenRouterLlmClient({ apiKey: "k", fetchImpl });
    expect(await llm.complete({ job: "route", system: "s", messages: [] })).toBe("ok");
  });
});

describe("no Claude anywhere (adr-027)", () => {
  it("has no Anthropic model as any job's default or fallback", () => {
    for (const job of Object.keys(JOB_CONFIG) as Job[]) {
      const { model, fallback } = JOB_CONFIG[job];
      expect(model).not.toMatch(/anthropic|claude/i);
      expect(fallback).not.toMatch(/anthropic|claude/i);
      expect(fallback).not.toBe(model);
    }
  });
});
