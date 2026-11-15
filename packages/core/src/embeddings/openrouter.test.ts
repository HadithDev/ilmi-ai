/**
 * The embedding adapter's refusals.
 *
 * Every test here guards a failure that would be SILENT in production: a short
 * response, a reordered one, or a wrong-width vector all produce a corpus whose
 * vectors are attached to the wrong text, and nothing downstream can detect
 * that. Retrieval would simply return the wrong rows.
 *
 * A live key is not needed — `fetchImpl` is injected.
 */

import { describe, expect, it } from "bun:test";
import { BGE_M3_DIMENSIONS, createOpenRouterEmbeddings } from "./openrouter.ts";

const vector = (seed: number) => Array.from({ length: BGE_M3_DIMENSIONS }, (_, i) => (i + seed) / 1000);

function stubFetch(payload: unknown, status = 200): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json" },
    })) as unknown as typeof fetch;
}

const provider = (fetchImpl: typeof fetch, overrides = {}) =>
  createOpenRouterEmbeddings({ apiKey: "sk-or-test", fetchImpl, maxRetries: 0, ...overrides });

describe("construction", () => {
  it("refuses to construct without a key, rather than embedding nothing", () => {
    // An absent key would otherwise surface as an empty corpus at query time,
    // which is indistinguishable from a corpus that was never ingested.
    expect(() => createOpenRouterEmbeddings({ apiKey: "" })).toThrow(/OPENROUTER_API_KEY/);
  });

  it("reports the model and dimensions it will produce", () => {
    const p = provider(stubFetch({ data: [] }));
    expect(p.dimensions).toBe(1024);
    expect(p.model).toBe("baai/bge-m3");
  });
});

describe("happy path", () => {
  it("returns one vector per input, in order", async () => {
    const p = provider(
      stubFetch({ data: [{ index: 0, embedding: vector(1) }, { index: 1, embedding: vector(2) }] }),
    );
    const out = await p.embed(["a", "b"], { role: "document" });
    expect(out.length).toBe(2);
    expect(out[0]![0]).toBeCloseTo(0.001);
    expect(out[1]![0]).toBeCloseTo(0.002);
  });

  it("reorders by the provider's own index rather than trusting array order", async () => {
    // A provider that returns out of order would otherwise pair every vector
    // with the wrong text, silently.
    const p = provider(
      stubFetch({ data: [{ index: 1, embedding: vector(2) }, { index: 0, embedding: vector(1) }] }),
    );
    const out = await p.embed(["a", "b"], { role: "document" });
    expect(out[0]![0]).toBeCloseTo(0.001);
    expect(out[1]![0]).toBeCloseTo(0.002);
  });

  it("does not call the provider for an empty batch", async () => {
    let called = false;
    const p = provider((async () => {
      called = true;
      return new Response("{}");
    }) as unknown as typeof fetch);
    expect(await p.embed([], { role: "query" })).toEqual([]);
    expect(called).toBe(false);
  });
});

describe("refusals — each of these would otherwise corrupt the corpus silently", () => {
  it("refuses a short response", async () => {
    const p = provider(stubFetch({ data: [{ index: 0, embedding: vector(1) }] }));
    await expect(p.embed(["a", "b"], { role: "document" })).rejects.toThrow(/1 vectors for 2 inputs/);
  });

  it("refuses a vector of the wrong width", async () => {
    // Neo4j would reject this only at index time, far from the cause.
    const p = provider(stubFetch({ data: [{ index: 0, embedding: [1, 2, 3] }] }));
    await expect(p.embed(["a"], { role: "document" })).rejects.toThrow(/3 dimensions, expected 1024/);
  });

  it("refuses a non-numeric vector", async () => {
    const p = provider(stubFetch({ data: [{ index: 0, embedding: ["nope"] }] }));
    await expect(p.embed(["a"], { role: "document" })).rejects.toThrow(/not an array of numbers/);
  });

  it("refuses an empty input rather than embedding whitespace", async () => {
    // A zero-information vector is still a point in the space, and will match.
    const p = provider(stubFetch({ data: [] }));
    await expect(p.embed(["fine", "   "], { role: "document" })).rejects.toThrow(/index 1 is empty/);
  });

  it("surfaces a provider error object", async () => {
    const p = provider(stubFetch({ error: { message: "model not found" } }));
    await expect(p.embed(["a"], { role: "document" })).rejects.toThrow(/model not found/);
  });

  it("does not retry a 4xx", async () => {
    let calls = 0;
    const p = provider(
      (async () => {
        calls += 1;
        return new Response("bad key", { status: 401 });
      }) as unknown as typeof fetch,
      { maxRetries: 3 },
    );
    await expect(p.embed(["a"], { role: "document" })).rejects.toThrow(/HTTP 401/);
    expect(calls).toBe(1);
  });
});

describe("batching", () => {
  it("splits a batch larger than the provider's limit and preserves order", async () => {
    let batches = 0;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      batches += 1;
      const body = JSON.parse(String(init.body)) as { input: string[] };
      return new Response(
        JSON.stringify({
          data: body.input.map((t, i) => ({ index: i, embedding: vector(Number(t)) })),
        }),
        { headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const p = provider(fetchImpl, { maxBatch: 2 });
    const out = await p.embed(["1", "2", "3", "4", "5"], { role: "document" });

    expect(out.length).toBe(5);
    expect(batches).toBe(3);
    // Order across batch boundaries is the thing that breaks if this is wrong.
    expect(out.map((v) => Math.round(v[0]! * 1000))).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("the query/document asymmetry is stated, not implied", () => {
  it("sends search_query for a question and search_document for a stored text", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      seen.push((JSON.parse(String(init.body)) as { input_type: string }).input_type);
      return new Response(JSON.stringify({ data: [{ index: 0, embedding: vector(1) }] }), {
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const p = provider(fetchImpl);
    await p.embed(["q"], { role: "query" });
    await p.embed(["d"], { role: "document" });
    expect(seen).toEqual(["search_query", "search_document"]);
  });
});
