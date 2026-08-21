/**
 * Event handlers — one per event type on the ingestion contract.
 *
 * Each is idempotent, because the feed will redeliver after a retry and the
 * whole corpus will be replayed whenever enrichment improves. "Runs twice,
 * same result" is a requirement here, not an aspiration.
 */

import {
  IngestionEvent,
  type RelationRetracted,
  type RelationSignedOff,
  type TranslationRetracted,
  type TranslationSignedOff,
} from "@ilmi/contracts";
import {
  retractRelation,
  retractTranslation,
  upsertRelation,
  upsertTranslation,
  ValidationError,
  type GraphClient,
} from "@ilmi/core";

export interface HandlerDeps {
  graph: GraphClient;
  log: (level: "info" | "warn" | "error", message: string, fields?: object) => void;
}

/**
 * Route one event.
 *
 * The payload is validated here rather than trusted from the queue. It crossed
 * a system boundary to get here, and a malformed event should fail loudly at
 * the door instead of writing a half-formed node that surfaces months later as
 * a hadith with no text.
 */
export async function handleEvent(deps: HandlerDeps, raw: unknown): Promise<void> {
  const parsed = IngestionEvent.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError("Malformed ingestion event", parsed.error.flatten());
  }

  const event = parsed.data;
  switch (event.event) {
    case "translation.signed_off":
      return onTranslationSignedOff(deps, event);
    case "translation.retracted":
      return onTranslationRetracted(deps, event);
    case "relation.signed_off":
      return onRelationSignedOff(deps, event);
    case "relation.retracted":
      return onRelationRetracted(deps, event);
  }
}

async function onTranslationSignedOff(
  { graph, log }: HandlerDeps,
  event: TranslationSignedOff,
): Promise<void> {
  // The authenticity gate. Ingestion is the first of two checks — retrieval
  // filters again — because the cost of a weak narration reaching someone
  // asking a religious question justifies two independent gates.
  if (event.hadith.grade !== "sahih") {
    log("info", "skipped: not answerable", {
      hadithId: event.hadith.hadithId,
      grade: event.hadith.grade,
    });
    return;
  }

  const applied = await upsertTranslation(graph, event);

  if (!applied) {
    // Not an error. A redelivered or out-of-order event is expected traffic on
    // an at-least-once queue, and dropping it is the correct outcome.
    log("info", "skipped: stale version", {
      hadithId: event.hadith.hadithId,
      language: event.language,
      version: event.version,
    });
    return;
  }

  log("info", "translation applied", {
    hadithId: event.hadith.hadithId,
    language: event.language,
    version: event.version,
  });

  // TODO(phase-2): enqueue enrichment for this hadith once all its expected
  // languages have landed. Enrichment reads the matn, so running it on first
  // sight would waste a model call that a later language invalidates.
}

async function onTranslationRetracted(
  { graph, log }: HandlerDeps,
  event: TranslationRetracted,
): Promise<void> {
  await retractTranslation(graph, event.hadithId, event.language);
  log("info", "translation retracted", {
    hadithId: event.hadithId,
    language: event.language,
    reason: event.reason,
  });
}

async function onRelationSignedOff(
  { graph, log }: HandlerDeps,
  event: RelationSignedOff,
): Promise<void> {
  await upsertRelation(graph, event);
  log("info", "relation applied", {
    relationId: event.relationId,
    type: event.type,
    reviewedBy: event.reviewedBy,
  });
}

async function onRelationRetracted(
  { graph, log }: HandlerDeps,
  event: RelationRetracted,
): Promise<void> {
  await retractRelation(graph, event.relationId);
  log("info", "relation retracted", { relationId: event.relationId });
}
