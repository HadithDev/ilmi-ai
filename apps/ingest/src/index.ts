/**
 * Ingest worker entrypoint.
 *
 * Consumes signed-off ahadith from the upstream system and projects them into
 * the graph. Offline, queue-driven, restartable — and safe to run twice, since
 * every write it performs is idempotent.
 */

import { Worker } from "bullmq";
import { applySchema, createGraphClient } from "@ilmi/core";
import { INGEST_QUEUE, QUEUE_PREFIX, loadEnv } from "./config.ts";
import { handleEvent } from "./handlers.ts";

const env = loadEnv();

const log = (level: "info" | "warn" | "error", message: string, fields: object = {}) =>
  console[level === "error" ? "error" : "log"](
    JSON.stringify({ level, message, ...fields, worker: "ingest" }),
  );

const graph = createGraphClient({
  uri: env.NEO4J_URI,
  user: env.NEO4J_USER,
  password: env.NEO4J_PASSWORD,
});

// Constraints and indexes are applied at boot, not by a migration step. They
// are idempotent, and the graph is rebuildable from scratch — so the schema
// travelling with the worker that writes it is simpler than keeping a separate
// migration in step with a store that gets recreated.
await graph.ping();
await applySchema(graph);
log("info", "graph schema applied");

const worker = new Worker(
  INGEST_QUEUE,
  async (job) => {
    await handleEvent({ graph, log }, job.data);
  },
  {
    connection: { host: env.REDIS_HOST, port: env.REDIS_PORT },
    prefix: QUEUE_PREFIX,
    concurrency: env.INGEST_CONCURRENCY,
    // Failures are retried with backoff. Most are transient — the graph
    // restarting, the model provider rate-limiting — and a malformed event
    // will exhaust its attempts and land in the failed set for inspection
    // rather than blocking the queue behind it.
    autorun: true,
  },
);

worker.on("failed", (job, error) => {
  log("error", "job failed", {
    jobId: job?.id,
    attempts: job?.attemptsMade,
    error: error.message,
  });
});

worker.on("error", (error) => {
  // Connection-level problems, distinct from a job throwing.
  log("error", "worker error", { error: error.message });
});

log("info", "ingest worker started", {
  queue: `${QUEUE_PREFIX}:${INGEST_QUEUE}`,
  concurrency: env.INGEST_CONCURRENCY,
});

/**
 * Graceful shutdown.
 *
 * `worker.close()` waits for in-flight jobs to finish before returning, so a
 * deploy does not abandon a half-applied event. ECS allows 30 seconds between
 * SIGTERM and SIGKILL, which is ample for graph writes.
 */
async function shutdown(signal: string): Promise<void> {
  log("info", "shutting down", { signal });
  await worker.close();
  await graph.close();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
