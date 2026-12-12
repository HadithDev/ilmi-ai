/**
 * Per-job model overrides (adr-018): what is sent, and what happens when an
 * override fails.
 */

import { describe, expect, it } from "bun:test";
import { createOpenRouterLlmClient } from "./openrouter.ts";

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

  it("falls back to the Claude default once when an override is refused", async () => {
    const { fetchImpl, bodies } = fakeFetch((m) => (m === "vendor/typo" ? 400 : 200));
    const llm = createOpenRouterLlmClient({ apiKey: "k", fetchImpl, models: { generation: "vendor/typo" } });
    expect(await llm.complete({ job: "generation", system: "s", messages: [] })).toBe("ok");
    expect(bodies.map((b) => b["model"])).toEqual(["vendor/typo", "anthropic/claude-opus-5.5"]);
    // The default is Claude: no forced reasoning-off, no provider pinning.
    expect(bodies[1]!["provider"]).toBeUndefined();
  });

  it("does not retry when the account is out of credit", async () => {
    const { fetchImpl, bodies } = fakeFetch(() => 402);
    const llm = createOpenRouterLlmClient({ apiKey: "k", fetchImpl, models: { generation: "vendor/open" } });
    await expect(llm.complete({ job: "generation", system: "s", messages: [] })).rejects.toThrow("402");
    expect(bodies).toHaveLength(1);
  });

  it("uses the default when asked to, override or not", async () => {
    const { fetchImpl, bodies } = fakeFetch(() => 200);
    const llm = createOpenRouterLlmClient({ apiKey: "k", fetchImpl, models: { generation: "vendor/open" } });
    await llm.complete({ job: "generation", system: "s", messages: [], preferDefault: true });
    expect(bodies[0]!["model"]).toBe("anthropic/claude-opus-5.5");
  });
});
