/**
 * Event handlers — one per event type on the ingestion contract.
 *
 * Each is idempotent, because the feed will redeliver after a retry and the
 * whole corpus will be replayed whenever enrichment improves. "Runs twice,
 * same result" is a requirement here, not an aspiration.
 */

import {
  InboundEvent,
  type TranslationRetracted,
  type TranslationSignedOff,
} from "@ilmi/contracts";
import {
  IlmiError,
  retractTranslation,
  upsertTranslation,
  ValidationError,
  type Database,
} from "@ilmi/core";

export interface HandlerDeps {
  db: Database;
  log: (level: "info" | "warn" | "error", message: string, fields?: object) => void;
}

/**
 * An event whose projection has not been rebuilt since the graph was retired.
 *
 * Thrown rather than logged-and-acknowledged, deliberately. The queue's
 * dead-letter queue is a holding pen: a rejected message stays there and can
 * be replayed once the projection exists, whereas an acknowledged one is gone.
 * Scripture has never been produced into this queue, so this costs nothing
 * today — and if it starts being produced, the loudest possible failure is
 * what we want rather than a corpus quietly missing its verses.
 */
export class NotMigratedError extends IlmiError {
  readonly code = "projection_not_migrated";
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
  const parsed = InboundEvent.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError("Malformed ingestion event", parsed.error.flatten());
  }

  const event = parsed.data;
  switch (event.event) {
    case "translation.signed_off":
      return onTranslationSignedOff(deps, event);
    case "translation.retracted":
      return onTranslationRetracted(deps, event);
    case "verse.published":
      return notMigrated(deps, "verse.published", { verseKey: event.verseKey });
    case "tafsir.published":
      return notMigrated(deps, "tafsir.published", { sectionId: event.sectionId });
    case "tafsir.retracted":
      return notMigrated(deps, "tafsir.retracted", { sectionId: event.sectionId });
    case "verse_hadith.linked":
      return notMigrated(deps, "verse_hadith.linked", { linkId: event.linkId });
    case "verse_hadith.unlinked":
      return notMigrated(deps, "verse_hadith.unlinked", { linkId: event.linkId });
    case "relation.signed_off":
      return notMigrated(deps, "relation.signed_off", { relationId: event.relationId });
    case "relation.retracted":
      return notMigrated(deps, "relation.retracted", { relationId: event.relationId });
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * Scripture — no projection since the graph was retired
 *
 * Verses, tafsir and verse-hadith links lived only in Neo4j. They were never
 * retrievable — the retriever searches hadith vectors and nothing else — and
 * nothing has ever produced them into this queue, so retiring the graph loses
 * no data that exists.
 *
 * They are the Qur'an and tafsir corpora, second and third in the mission, so
 * this is a gap to close rather than a decision. Until it is closed these
 * reject loudly into the dead-letter queue instead of being acknowledged, so
 * the day something does produce them, nothing is lost.
 * ────────────────────────────────────────────────────────────────────────── */

function notMigrated({ log }: HandlerDeps, what: string, fields: object): never {
  log("error", `${what}: no projection since the graph was retired`, fields);
  throw new NotMigratedError(
    `${what} has no projection. Verses and tafsir lived in Neo4j and have not ` +
      "been rebuilt in Postgres. The message is rejected rather than dropped so " +
      "it can be replayed from the dead-letter queue once they are.",
  );
}

async function onTranslationSignedOff(
  { db, log }: HandlerDeps,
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

  const applied = await upsertTranslation(db, event);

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
  { db, log }: HandlerDeps,
  event: TranslationRetracted,
): Promise<void> {
  await retractTranslation(db, event.hadithId, event.language);
  log("info", "translation retracted", {
    hadithId: event.hadithId,
    language: event.language,
    reason: event.reason,
  });
}


