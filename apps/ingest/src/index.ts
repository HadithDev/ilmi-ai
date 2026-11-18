/**
 * Ingest worker entrypoint.
 *
 * Consumes signed-off narrations published by the Hadith Translation system
 * and projects them into the graph. Offline, restartable, and safe to run
 * twice — every write it performs is idempotent and version-guarded.
 *
 * The broker is chosen at boot and hidden behind a port, so the worker's
 * behaviour is identical whether messages arrive from SQS or from BullMQ.
 */

import { createDb } from "@ilmi/core";
import { INGEST_QUEUE, QUEUE_PREFIX, loadEnv } from "./config.ts";
import { handleEvent } from "./handlers.ts";
import { createSqsTransport } from "./transport/sqs.ts";
import { createBullmqTransport } from "./transport/bullmq.ts";
import type { Transport } from "./transport/types.ts";

const env = loadEnv();

const log = (level: "info" | "warn" | "error", message: string, fields: object = {}) =>
  console[level === "error" ? "error" : "log"](
    JSON.stringify({ level, message, ...fields, worker: "ingest" }),
  );

// Narrations land in Postgres. The graph held them only because it also held
// the vectors; both have moved, and this is the one that is the source of truth.
const { db, close: closeDb } = createDb({ url: env.DATABASE_URL, maxConnections: 8 });

// Constraints and indexes are applied at boot rather than by a migration
// step: they are idempotent, and the graph is rebuildable from scratch, so
// the schema travelling with the worker that writes it is simpler than
// keeping a separate migration in step with a store that gets recreated.


const transport: Transport =
  env.QUEUE_DRIVER === "sqs"
    ? createSqsTransport({
        queueUrl: env.SQS_QUEUE_URL!,
        region: env.AWS_REGION,
        ...(env.SQS_ENDPOINT ? { endpoint: env.SQS_ENDPOINT } : {}),
        concurrency: env.INGEST_CONCURRENCY,
        log,
      })
    : createBullmqTransport({
        queue: INGEST_QUEUE,
        prefix: QUEUE_PREFIX,
        host: env.REDIS_HOST,
        port: env.REDIS_PORT,
        concurrency: env.INGEST_CONCURRENCY,
        log,
      });

log("info", "ingest worker started", {
  transport: transport.name,
  concurrency: env.INGEST_CONCURRENCY,
});

/**
 * Graceful shutdown.
 *
 * `stop()` waits for the in-flight batch rather than abandoning it. ECS allows
 * thirty seconds between SIGTERM and SIGKILL, which is ample for graph writes —
 * and an abandoned message would redeliver anyway, so this is about keeping a
 * deploy from looking like a burst of failures.
 */
let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log("info", "shutting down", { signal });
  await transport.stop();
  await closeDb();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await transport.run(async (payload) => {
  await handleEvent({ db, log }, payload);
});
