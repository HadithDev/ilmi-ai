/**
 * SQS consumer.
 *
 * The producer writes one standard (non-FIFO) queue per destination and puts
 * the bare canonical event in the message body — no envelope to unwrap.
 *
 * Standard queues give at-least-once delivery and no ordering guarantee. Both
 * are fine here and neither is worked around: duplicates and out-of-order
 * events are rejected by the version guard on the graph write, which is a
 * stronger defence than anything the broker could offer, because it also
 * covers a replayed backfill.
 */

import {
  DeleteMessageBatchCommand,
  ReceiveMessageCommand,
  SQSClient,
  type Message,
} from "@aws-sdk/client-sqs";
import type { MessageHandler, Transport } from "./types.ts";

export interface SqsConfig {
  queueUrl: string;
  region: string;
  /** Set for LocalStack or another SQS-compatible endpoint. */
  endpoint?: string;
  /** Messages handled in parallel within a batch. */
  concurrency: number;
  log: (level: "info" | "warn" | "error", message: string, fields?: object) => void;
}

/** SQS caps a receive at 10, and long-poll at 20 seconds. Both are the maximum
 *  on purpose: fewer, longer calls cost less and poll no slower. */
const MAX_MESSAGES = 10;
const WAIT_SECONDS = 20;

export function createSqsTransport(config: SqsConfig): Transport {
  const client = new SQSClient({
    region: config.region,
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
  });

  let running = false;
  let draining: Promise<void> | null = null;
  /** Aborts the in-flight long poll so shutdown does not wait out its 20
   *  seconds. Without this, `stop()` blocks until the current receive returns,
   *  which is most of an ECS termination window spent doing nothing. */
  let inFlight: AbortController | null = null;

  async function handleBatch(messages: Message[], handler: MessageHandler): Promise<void> {
    const succeeded: Message[] = [];

    // Bounded parallelism rather than Promise.all over the whole batch: the
    // handler writes to the graph, and unbounded concurrency there buys no
    // throughput while multiplying lock contention on the same nodes.
    const queue = [...messages];
    const workers = Array.from({ length: Math.min(config.concurrency, queue.length) }, async () => {
      for (let message = queue.shift(); message; message = queue.shift()) {
        try {
          await handler(JSON.parse(message.Body ?? "null"));
          succeeded.push(message);
        } catch (error) {
          // Deliberately not deleted. SQS makes it visible again after the
          // queue's visibility timeout and moves it to the dead-letter queue
          // once maxReceiveCount is exceeded — both configured on the queue,
          // not here.
          config.log("error", "message failed", {
            messageId: message.MessageId,
            // How many times SQS has handed this to us. A climbing count is
            // the signal that something is stuck rather than merely slow.
            receiveCount: message.Attributes?.ApproximateReceiveCount,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    });

    await Promise.all(workers);
    await deleteAll(succeeded);
  }

  async function deleteAll(messages: Message[]): Promise<void> {
    if (messages.length === 0) return;

    const result = await client.send(
      new DeleteMessageBatchCommand({
        QueueUrl: config.queueUrl,
        Entries: messages.map((message, index) => ({
          Id: String(index),
          ReceiptHandle: message.ReceiptHandle!,
        })),
      }),
    );

    // A failed delete means the message returns and is processed again. Safe,
    // because every write is idempotent — but worth seeing, since a persistent
    // delete failure looks exactly like an infinite redelivery loop.
    if (result.Failed?.length) {
      config.log("warn", "some deletes failed; those messages will redeliver", {
        count: result.Failed.length,
      });
    }
  }

  return {
    name: "sqs",

    async run(handler) {
      running = true;
      draining = (async () => {
        while (running) {
          inFlight = new AbortController();
          try {
            const { Messages } = await client.send(
              new ReceiveMessageCommand({
                QueueUrl: config.queueUrl,
                MaxNumberOfMessages: MAX_MESSAGES,
                WaitTimeSeconds: WAIT_SECONDS,
                // `MessageSystemAttributeNames`, not the deprecated
                // `AttributeNames` — the v3 SDK types reject the old field.
                MessageSystemAttributeNames: ["ApproximateReceiveCount"],
              }),
              { abortSignal: inFlight.signal },
            );

            if (Messages?.length) await handleBatch(Messages, handler);
          } catch (error) {
            // An abort during shutdown is expected, not a failure.
            if (!running) break;
            // Connection trouble, throttling, expired credentials. Back off
            // briefly rather than spinning — the long poll already paces the
            // happy path, so this only matters when the call itself fails.
            config.log("error", "receive failed", {
              error: error instanceof Error ? error.message : String(error),
            });
            await Bun.sleep(5_000);
          }
        }
      })();

      await draining;
    },

    async stop() {
      running = false;
      // Cancel the long poll first, then wait for the loop to unwind. Any
      // batch already being handled still finishes — a message abandoned
      // mid-handler would redeliver safely, but finishing cleanly keeps a
      // deploy from looking like a burst of failures.
      inFlight?.abort();
      await draining;
      client.destroy();
    },
  };
}
