/**
 * Runtime compatibility smoke test.
 *
 * Bun's remaining rough edges are concentrated in libraries that do
 * socket-level or native work, and this stack has exactly two: the Neo4j
 * driver and (once the ingest worker lands) BullMQ via ioredis. Both are
 * load-bearing, and discovering a problem after the architecture is built
 * around them is expensive.
 *
 * Run this on day one, and again on the first arm64 image:
 *
 *   DATABASE_URL=postgres://... QDRANT_URL=http://localhost:6333 \
 *     bun run scripts/smoke-infra.ts
 *
 * If it fails, the fallback is cheap: the same Hono code runs unchanged on
 * Node. That portability is a large part of why Hono was chosen over a
 * Node-coupled framework.
 */

import { sql } from "drizzle-orm";
import { createDb, createVectorStore } from "@ilmi/core";

const sqlOne = sql`SELECT 1`;

type State = "ok" | "fail" | "skip";
const results: Array<{ check: string; state: State; detail: string }> = [];

/** Thrown by a check that cannot run, as distinct from one that ran and
 *  failed. Conflating the two makes an unconfigured laptop look like a broken
 *  runtime, which is exactly the signal this script exists to give. */
class Skipped extends Error {}

async function check(name: string, fn: () => Promise<string>): Promise<void> {
  try {
    results.push({ check: name, state: "ok", detail: await fn() });
  } catch (error) {
    const skipped = error instanceof Skipped;
    results.push({
      check: name,
      state: skipped ? "skip" : "fail",
      detail: error instanceof Error ? error.message : String(error),
    });
  }
}

function requireEnv(): { uri: string; user: string; password: string } {
  const uri = process.env.NEO4J_URI;
  const user = process.env.NEO4J_USER;
  const password = process.env.NEO4J_PASSWORD;
  if (!uri || !user || !password) throw new Skipped("NEO4J_* not set");
  return { uri, user, password };
}

console.log(`bun ${Bun.version} on ${process.platform}/${process.arch}\n`);

await check("postgres: connect", async () => {
  const { db, close } = createDb({ url: process.env.DATABASE_URL ?? "", maxConnections: 1 });
  try {
    await db.execute(sqlOne);
    return "reachable";
  } finally {
    await close();
  }
});

await check("qdrant: reachable and populated", async () => {
  // Not merely reachable. An empty store answers every question with no
  // matches, the agent refuses for want of evidence, and every health check
  // passes — so the only useful smoke test is whether it holds anything.
  const vectors = createVectorStore({
    url: process.env.QDRANT_URL ?? "",
    ...(process.env.QDRANT_API_KEY ? { apiKey: process.env.QDRANT_API_KEY } : {}),
  });
  const n = await vectors.count();
  if (n === 0) throw new Error("reachable but EMPTY — nothing can be cited");
  return `${n} vectors`;
});

await check("neo4j-driver: vector index support", async () => {
  const graph = createGraphClient(requireEnv());
  try {
    // Vector indexes arrived in 5.11. Without them the whole retrieval design
    // needs a separate vector store, so this is worth failing loudly on.
    const rows = await graph.read<{ name: string }>(
      "SHOW PROCEDURES YIELD name WHERE name STARTS WITH 'db.index.vector' RETURN name LIMIT 1",
    );
    if (rows.length === 0) throw new Error("no vector index procedures — Neo4j is older than 5.11");
    return "vector indexes available";
  } finally {
    await graph.close();
  }
});

// BullMQ is checked here once apps/ingest exists — it is the other dependency
// whose Bun compatibility must be proven rather than assumed.

const LABEL: Record<State, string> = { ok: "ok  ", fail: "FAIL", skip: "skip" };

console.log("check                              result");
console.log("──────────────────────────────────────────────────────────────");
for (const r of results) {
  console.log(`${r.check.padEnd(34)} ${LABEL[r.state]} ${r.detail}`);
}

const failed = results.filter((r) => r.state === "fail");
const skipped = results.filter((r) => r.state === "skip");

if (skipped.length > 0) {
  console.log(`\n${skipped.length} check(s) skipped — set NEO4J_* to run them.`);
}

// Only a real failure is a failure. A skipped check exits 0 so this can sit in
// CI before the infrastructure it tests exists.
process.exit(failed.length > 0 ? 1 : 0);
