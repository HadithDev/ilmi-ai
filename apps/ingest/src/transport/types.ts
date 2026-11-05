/**
 * The transport port.
 *
 * The worker's job — validate an event and project it into the graph — is the
 * same whether the message arrived from SQS in production or BullMQ on a
 * laptop. Keeping the broker behind this interface is what made swapping them
 * a one-file change rather than a rewrite.
 */

/** Handle one message. Throwing means "do not acknowledge" — the broker will
 *  redeliver, and the consumer's version guard makes that safe. */
export type MessageHandler = (payload: unknown) => Promise<void>;

export interface Transport {
  /** A short name for logs. */
  readonly name: string;
  /** Consume until `stop()` is called. Resolves once draining is complete. */
  run(handler: MessageHandler): Promise<void>;
  /** Stop accepting new messages and let in-flight work finish. */
  stop(): Promise<void>;
}
