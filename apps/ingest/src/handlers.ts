/**
 * Event handlers — one per event type on the ingestion contract.
 *
 * Each is idempotent, because the feed will redeliver after a retry and the
 * whole corpus will be replayed whenever enrichment improves. "Runs twice,
 * same result" is a requirement here, not an aspiration.
 */

import {
  InboundEvent,
  type RelationRetracted,
  type RelationSignedOff,
  type TafsirPublished,
  type TafsirRetracted,
  type TranslationRetracted,
  type TranslationSignedOff,
  type VerseHadithLinked,
  type VerseHadithUnlinked,
  type VersePublished,
} from "@ilmi/contracts";
import {
  linkVerseHadith,
  retractRelation,
  retractTafsir,
  retractTranslation,
  unlinkVerseHadith,
  upsertRelation,
  upsertTafsir,
  upsertTranslation,
  upsertVerse,
  ValidationError,
  type GraphClient,
  type ProjectionResult,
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
    case "relation.signed_off":
      return onRelationSignedOff(deps, event);
    case "relation.retracted":
      return onRelationRetracted(deps, event);
    case "verse.published":
      return onVersePublished(deps, event);
    case "tafsir.published":
      return onTafsirPublished(deps, event);
    case "tafsir.retracted":
      return onTafsirRetracted(deps, event);
    case "verse_hadith.linked":
      return onVerseHadithLinked(deps, event);
    case "verse_hadith.unlinked":
      return onVerseHadithUnlinked(deps, event);
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * Scripture
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Describe a projection outcome without turning routine waiting into noise.
 *
 * `held` has to stay distinguishable from both success and failure. A
 * verse-hadith link whose hadith is not signed off yet will be held for months
 * and that is correct behaviour; logging it as an error would bury the
 * failures that matter, and logging it as applied would hide a real gap.
 */
function logProjection(
  { log }: HandlerDeps,
  result: ProjectionResult,
  what: string,
  fields: object,
): void {
  if (result === "applied") log("info", `${what} applied`, fields);
  else if (result === "stale") log("info", `skipped: stale version`, { what, ...fields });
  else log("info", `held: dependency not yet ingested`, { what, ...fields });
}

async function onVersePublished(deps: HandlerDeps, event: VersePublished): Promise<void> {
  // No grade gate here, and none is possible: the Qur'anic text is not a
  // transmitted report and has no chain to assess. It is the one thing in the
  // corpus that needs no authenticity filter.
  const result = await upsertVerse(deps.graph, event);
  logProjection(deps, result, "verse", { verseKey: event.verseKey, version: event.version });
}

async function onTafsirPublished(deps: HandlerDeps, event: TafsirPublished): Promise<void> {
  const result = await upsertTafsir(deps.graph, event);
  logProjection(deps, result, "tafsir", {
    sectionId: event.sectionId,
    verseKey: event.verseKey,
    edition: event.edition.name,
    reviewState: event.provenance.reviewState,
  });
}

async function onTafsirRetracted(deps: HandlerDeps, event: TafsirRetracted): Promise<void> {
  await retractTafsir(deps.graph, event.sectionId);
  deps.log("info", "tafsir retracted", { sectionId: event.sectionId });
}

async function onVerseHadithLinked(deps: HandlerDeps, event: VerseHadithLinked): Promise<void> {
  const result = await linkVerseHadith(deps.graph, event);
  logProjection(deps, result, "verse-hadith link", {
    linkId: event.linkId,
    verseKey: event.verseKey,
    hadithId: event.hadithId,
  });
}

async function onVerseHadithUnlinked(deps: HandlerDeps, event: VerseHadithUnlinked): Promise<void> {
  await unlinkVerseHadith(deps.graph, event.linkId);
  deps.log("info", "verse-hadith link removed", { linkId: event.linkId });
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
