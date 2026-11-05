/**
 * BullMQ consumer — local development only.
 *
 * Kept because it needs no AWS credentials and no emulator, which makes it the
 * fastest way to push a synthetic event through the worker while iterating.
 * Production reads SQS; see `sqs.ts`.
 */

import { Worker } from "bullmq";
import type { MessageHandler, Transport } from "./types.ts";

export interface BullmqConfig {
  queue: string;
  prefix: string;
  host: string;
  port: number;
  concurrency: number;
  log: (level: "info" | "warn" | "error", message: string, fields?: object) => void;
}

export function createBullmqTransport(config: BullmqConfig): Transport {
  let worker: Worker | null = null;

  return {
    name: "bullmq",

    async run(handler: MessageHandler) {
      worker = new Worker(config.queue, async (job) => handler(job.data), {
        connection: { host: config.host, port: config.port },
        prefix: config.prefix,
        concurrency: config.concurrency,
        autorun: true,
      });

      worker.on("failed", (job, error) => {
        config.log("error", "job failed", {
          jobId: job?.id,
          attempts: job?.attemptsMade,
          error: error.message,
        });
      });
      worker.on("error", (error) => {
        config.log("error", "worker error", { error: error.message });
      });

      // Hold the process open until stopped, mirroring the SQS transport's
      // contract that `run` resolves only once draining is complete.
      await new Promise<void>((resolve) => worker!.on("closed", resolve));
    },

    async stop() {
      await worker?.close();
    },
  };
}
