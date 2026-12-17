/**
 * Enrichment worker entrypoint.
 *
 * Generates the questions, scenarios and summaries that close the vocabulary
 * gap, embeds them, and writes the vectors. Offline, restartable, and safe to
 * run twice — the version marker on each narration is the resume point.
 *
 * ┌─ Why this is its own app ──────────────────────────────────────────────┐
 * │ Its resource profile is nothing like the ingest worker's: LLM-bound,   │
 * │ slow, batchable, and it spends money per item. Ingest is database-     │
 * │ bound, fast, and free. Sharing a process would mean one set of         │
 * │ concurrency and retry settings serving two workloads that want         │
 * │ opposite ones.                                                        │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * Book-scoped by intent: `ENRICH_COLLECTION` narrows a run to one collection,
 * which is how the corpus is ingested. See adr-010.
 */

import {
  createModelClient,
  createOpenRouterEmbeddings,
  enrichHadith,
  ENRICHMENT_VERSION,
  hadithNeedingEnrichment,
  recordEnrichment,
  createDb,
  createVectorStoreWithSchema,
  type StoredVector,
} from "@ilmi/core";
import { HadithId } from "@ilmi/contracts";
import { fnv1a } from "@ilmi/core";
import { loadEnv } from "./config.ts";

const env = loadEnv();

const log = (level: "info" | "warn" | "error", message: string, fields: object = {}) =>
  console[level === "error" ? "error" : "log"](
    JSON.stringify({ level, message, ...fields, worker: "enrich" }),
  );



const llm = createModelClient({
  provider: env.LLM_PROVIDER,
  openrouterApiKey: env.OPENROUTER_API_KEY,
  anthropicApiKey: env.ANTHROPIC_API_KEY,
  appName: "Ilmi AI",
});

const embedder = createOpenRouterEmbeddings({
  apiKey: env.OPENROUTER_API_KEY!,
  model: env.EMBEDDING_MODEL,
});

// The corpus is the source of truth and the work queue; the vector store is
// what this run derives from it.
const { db, close: closeDb } = createDb({ url: env.DATABASE_URL, maxConnections: 4 });

const vectorStore = createVectorStoreWithSchema({
  url: env.QDRANT_URL,
  ...(env.QDRANT_API_KEY ? { apiKey: env.QDRANT_API_KEY } : {}),
});

// Created here rather than by a migration: the vector store is a DERIVED
// artefact, meant to be droppable and rebuildable, so its schema has to be
// able to recreate itself. Idempotent.
await vectorStore.ensureSchema();
log("info", "vector store ready", { store: vectorStore.name, url: env.QDRANT_URL });

log("info", "enrichment worker started", {
  version: ENRICHMENT_VERSION,
  model: env.EMBEDDING_MODEL,
  dimensions: embedder.dimensions,
  collection: env.ENRICH_COLLECTION ?? "all",
  chapter: env.ENRICH_CHAPTER ?? "all",
  concurrency: env.ENRICH_CONCURRENCY,
  limit: env.ENRICH_LIMIT ?? "none",
  loopSeconds: env.ENRICH_LOOP_SECONDS ?? "one pass",
  settleSeconds: env.ENRICH_LOOP_SECONDS ? (env.ENRICH_SETTLE_SECONDS ?? 600) : (env.ENRICH_SETTLE_SECONDS ?? 0),
});

/** How many narrations are fetched per round. */
const PAGE = 50;

let enriched = 0;
let failed = 0;
let vectors = 0;
const failures = new Map<string, number>();

/**
 * Narrations attempted in this run, successfully or not.
 *
 * The loop selects by "has no enrichment at this version", and a FAILED
 * narration still has none — so without this it is re-selected on the next
 * page and the worker spins forever on the same rows. That is exactly what
 * happened the first time this ran: an invalid model id made every call fail,
 * and the run never terminated because nothing was ever marked done.
 *
 * A failure is a thing to report and move past, not to retry inside the same
 * run. The next run picks it up, by which time the cause may be fixed.
 */
const attempted = new Set<string>();

/**
 * The subset of `attempted` that FAILED.
 *
 * Passed into the selection query so the page advances past them. `attempted`
 * cannot do that job: a narration that succeeded is excluded by its version
 * marker anyway, and filtering a page in memory after the database has already
 * filled it with the same failures just yields an empty page and ends the run.
 *
 * Measured 2026-11-22: 51 narrations failed schema validation, sorted first by
 * `ORDER BY hadith_id`, and stopped a run that still had 17,015 to do — while
 * logging "run complete".
 */
const failedIds = new Set<string>();

/**
 * Enrich one narration end to end.
 *
 * Order matters on failure. The vectors are written BEFORE the version marker,
 * so a crash between them leaves a narration that is re-selected and redone —
 * wasteful but correct. The reverse order would leave one marked done with no
 * vectors, which is silent and unrecoverable without a version bump.
 */
async function one(row: Awaited<ReturnType<typeof hadithNeedingEnrichment>>[number]): Promise<void> {
  const matn = Object.fromEntries(
    Object.entries(row.matn).filter(([, v]) => typeof v === "string" && v.trim()),
  ) as Record<string, string>;

  const result = await enrichHadith(llm, {
    hadithId: row.hadithId,
    reference: row.reference,
    collection: row.collection,
    ...(row.chapterName ? { chapterName: row.chapterName } : {}),
    matn,
  });

  // A re-derivation must not leave the previous version's vectors in place: a
  // stale generated question is still a perfectly good match and would keep
  // being returned alongside the new ones.
  await vectorStore.clear(HadithId.parse(row.hadithId));

  const texts = result.units.map((u) => u.text);
  const vecs = await embedder.embed(texts, { role: "document" });

  const embedded: StoredVector[] = result.units.map((unit, i) => ({
    ...unit,
    vector: vecs[i]!,
    model: embedder.model,
    enrichmentVersion: result.stored.enrichmentVersion,
    // Derived here, so every store builds the same identifier from it and a
    // corpus can move between stores without being re-derived.
    textHash: fnv1a(unit.text),
    // The gate's fields travel WITH the vector so retrieval can reject a
    // candidate before paying for it. Safe only because a change to any of
    // them upstream clears the enrichment marker (see corpus/upsert.ts) and
    // this narration is re-derived.
    grade: row.grade as StoredVector["grade"],
    gradeAssessed: row.gradeAssessed,
    rung: row.rung,
    tier: row.tier,
  }));

  const written = await vectorStore.write(embedded);
  await recordEnrichment(db, row.hadithId, result.stored);

  vectors += written.written;
  enriched += 1;

  if (written.held > 0) {
    log("warn", "some vectors were held", { hadithId: row.hadithId, held: written.held });
  }
}

/**
 * In loop mode, how long a narration must be quiet before it is enriched.
 * Unset for a one-off run, which enriches whatever is outstanding now.
 */
const settledSeconds = env.ENRICH_LOOP_SECONDS
  ? (env.ENRICH_SETTLE_SECONDS ?? 600)
  : env.ENRICH_SETTLE_SECONDS;

/** One pass over everything outstanding. */
async function pass(): Promise<void> {
    for (;;) {
      const remaining = env.ENRICH_LIMIT ? env.ENRICH_LIMIT - enriched : PAGE;
      if (remaining <= 0) break;

      const rows = await hadithNeedingEnrichment(db, {
        ...(env.ENRICH_COLLECTION ? { collection: env.ENRICH_COLLECTION } : {}),
        ...(env.ENRICH_CHAPTER ? { chapterMatch: env.ENRICH_CHAPTER } : {}),
        version: env.ENRICH_FORCE ? "__force__" : ENRICHMENT_VERSION,
        ...(settledSeconds !== undefined ? { settledSeconds } : {}),
        limit: Math.min(PAGE, remaining),
        // Skip this run's failures in SQL, so the page moves on rather than
        // returning the same wall of poison rows forever.
        ...(failedIds.size > 0 ? { exclude: [...failedIds] } : {}),
      });
      if (rows.length === 0) break;

      // Every row already tried this run means another page would be the same
      // page, so stop rather than spin.
      //
      // Two different situations reach here and the message must not conflate
      // them. Normally it means the remainder are failing. Under ENRICH_FORCE it
      // means the opposite — selection ignores the version marker, so a narration
      // that was just enriched successfully is selected again forever, and this
      // guard is the only thing that ends the run.
      const fresh = rows.filter((r) => !attempted.has(r.hadithId));
      if (fresh.length === 0) {
        log(env.ENRICH_FORCE ? "info" : "warn", env.ENRICH_FORCE
          ? "stopping: every selected narration has been processed this run"
          : "stopping: every remaining narration already failed this run", {
          enriched,
          failed,
        });
        break;
      }

      // Bounded concurrency over the page. A failure takes its own narration
      // down and nothing else — the version marker means it is simply re-selected
      // next run, so there is no partial state to unwind.
      for (let i = 0; i < fresh.length; i += env.ENRICH_CONCURRENCY) {
        const slice = fresh.slice(i, i + env.ENRICH_CONCURRENCY);
        for (const row of slice) attempted.add(row.hadithId);
        const results = await Promise.allSettled(slice.map(one));
        for (const [j, r] of results.entries()) {
          if (r.status === "rejected") {
            failed += 1;
            const reason = String(r.reason?.message ?? r.reason).split(/[:(]/)[0]!.trim();
            failures.set(reason, (failures.get(reason) ?? 0) + 1);
            failedIds.add(slice[j]!.hadithId);
            log("error", "enrichment failed", {
              hadithId: slice[j]!.hadithId,
              error: String(r.reason?.message ?? r.reason).slice(0, 200),
            });
          }
        }
        log("info", "progress", { enriched, failed, vectors });
      }
    }

  // A quiet pass in loop mode is the normal case, every few minutes; saying so
  // each time would bury the passes that did something.
  if (env.ENRICH_LOOP_SECONDS && enriched === 0 && failed === 0) return;

  log("info", "run complete", {
    enriched,
    failed,
    vectors,
    vectorsPerHadith: enriched > 0 ? Math.round(vectors / enriched) : 0,
    failureReasons: Object.fromEntries(failures),
  });
}

// ECS stops a task with SIGTERM. Finish the narrations in flight rather than
// dying between the vector write and the marker — that order is safe either
// way, but a clean stop costs nothing and avoids redoing them.
let stopping = false;
process.on("SIGTERM", () => {
  stopping = true;
  log("info", "stopping after the current pass");
});

try {
  for (;;) {
    await pass();
    if (!env.ENRICH_LOOP_SECONDS || stopping) break;

    // Each pass starts clean. A narration that failed last pass is tried
    // again — the cause (a rate limit, a provider outage) has usually passed,
    // and the in-pass guards still stop it spinning within one pass.
    attempted.clear();
    failedIds.clear();
    failures.clear();
    enriched = 0;
    failed = 0;
    vectors = 0;

    await new Promise((r) => setTimeout(r, env.ENRICH_LOOP_SECONDS! * 1000));
    if (stopping) break;
  }
} finally {
  await closeDb();
}
