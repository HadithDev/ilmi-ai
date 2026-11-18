/**
 * Boot-time configuration guards.
 *
 * These exist because of a real outage shape rather than a hypothetical one:
 * `ANTHROPIC_API_KEY` was required unconditionally long after the eager
 * Anthropic client that needed it was replaced by the provider port. Two
 * services then refused to start — ECS reported `did not contain json key
 * ANTHROPIC_API_KEY` — over a key no code path would have read. A stale
 * requirement is invisible until it blocks a deploy, so it gets a test.
 */

import { describe, expect, it } from "bun:test";
import { loadEnv } from "./env.ts";

/** Everything `loadEnv` needs, minus whatever a case is probing. */
const BASE = {
  NODE_ENV: "development",
  DATABASE_URL: "postgres://localhost:5432/ilmi",
  QDRANT_URL: "http://localhost:6333",
  SESSION_SECRET: "x".repeat(32),
  OPENROUTER_API_KEY: "sk-or-test",
} as const;

describe("loadEnv", () => {
  it("boots with no ANTHROPIC_API_KEY at all", () => {
    // The whole point. OpenRouter serves every model call and every
    // embedding; a second vendor's credential is not a precondition.
    const env = loadEnv({ ...BASE });
    expect(env.LLM_PROVIDER).toBe("openrouter");
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("requires ANTHROPIC_API_KEY only when that provider is selected", () => {
    expect(() => loadEnv({ ...BASE, LLM_PROVIDER: "anthropic" })).toThrow(
      /LLM_PROVIDER=anthropic requires ANTHROPIC_API_KEY/,
    );
    expect(() =>
      loadEnv({ ...BASE, LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-test" }),
    ).not.toThrow();
  });

  it("requires OPENROUTER_API_KEY even when the provider is Anthropic", () => {
    // Embeddings have one adapter. Selecting Anthropic for model calls does
    // not give the embedder a provider — it would receive `undefined` and
    // fail on the first question instead of at boot.
    const { OPENROUTER_API_KEY: _omitted, ...withoutKey } = BASE;
    expect(() =>
      loadEnv({ ...withoutKey, LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-test" }),
    ).toThrow(/OPENROUTER_API_KEY is required regardless of LLM_PROVIDER/);
  });

  it("narrows OPENROUTER_API_KEY to a string for consumers", () => {
    // `container.ts` passes this straight to the embedder with no assertion.
    // If the type ever widens back to `string | undefined`, that line breaks
    // at compile time rather than at runtime — which is the intent.
    const key: string = loadEnv({ ...BASE }).OPENROUTER_API_KEY;
    expect(key).toBe("sk-or-test");
  });

  it("refuses the fixture agent in production", () => {
    expect(() =>
      loadEnv({ ...BASE, NODE_ENV: "production", ILMI_FIXTURE_AGENT: "true" }),
    ).toThrow(/ILMI_FIXTURE_AGENT cannot be enabled in production/);
  });

  it("requires somewhere to search and something to search over", () => {
    // Both are absolute. Without QDRANT_URL there are no vectors and every
    // question is refused for want of evidence; without DATABASE_URL there is
    // no narration to cite even when a vector matches. Neither failure is
    // visible from outside — the system answers "I have no verified sources"
    // in both cases, fluently and at 200 OK.
    const { QDRANT_URL: _q, ...noQdrant } = BASE;
    expect(() => loadEnv({ ...noQdrant })).toThrow(/QDRANT_URL/);

    const { DATABASE_URL: _d, ...noDb } = BASE;
    expect(() => loadEnv({ ...noDb })).toThrow(/DATABASE_URL/);
  });

  it("reports every invalid field at once, not just the first", () => {
    // A remote task definition costs a full deploy cycle per restart, so one
    // problem per attempt is the expensive failure mode.
    let message = "";
    try {
      loadEnv({ ...BASE, SESSION_SECRET: "short", DATABASE_URL: "" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("SESSION_SECRET");
    expect(message).toContain("DATABASE_URL");
  });
});
