/**
 * Bootstrap runner — seed the graph from upstream, or verify that it would work.
 *
 *   bun run apps/ingest/src/bootstrap/run.ts --dry-run
 *   bun run apps/ingest/src/bootstrap/run.ts --only quran
 *   bun run apps/ingest/src/bootstrap/run.ts --only hadith --book "Sahih Bukhari" --limit 500
 *
 * `--dry-run` reads upstream, builds every event, validates it against the
 * contract and writes nothing. That is the check worth running before any real
 * pass: it proves the producer and the consumer agree about *real rows*, which
 * no unit test with a fixture can establish.
 *
 * Without `--dry-run`, events go through the same `handleEvent` the queue
 * consumer uses. Not a parallel ingestion path — the identical one — so a
 * successful bootstrap is evidence about the deployed worker and not just
 * about this script.
 *
 * ORDER WAS LOAD-BEARING when every stage had a projection: quran, then
 * hadith, then tafsir, then links. Only hadith has one now. Tafsir
 * attaches to a verse and a link needs both endpoints; running out of order
 * leaves them held rather than applied. The default order below is correct.
 */

import { createDb } from "@ilmi/core";
import { handleEvent } from "../handlers.ts";
import {
  buildTafsirEvent,
  buildTranslationEvent,
  buildVerseEvent,
  buildVerseHadithEvent,
  connectUpstream,
  countPublishable,
  loadGradeAssessedBooks,
  streamTafsir,
  streamTranslations,
  streamVerseHadithLinks,
  streamVerses,
} from "./upstream.ts";

type Stage = "quran" | "hadith" | "tafsir" | "links";
/**
 * Stages this runner knows about, and the order they must run in.
 *
 * ⚠️ Only `hadith` has a projection. Verses, tafsir and verse-hadith links
 * lived in Neo4j; since it was retired their handlers reject to the
 * dead-letter queue, so a live run that touched them would die on the first
 * row. They stay listed because `--dry-run --only quran` still validates
 * thousands of real upstream rows against the contract, which is worth
 * keeping — but they are no longer reachable by default.
 */
const STAGE_ORDER: Stage[] = ["quran", "hadith", "tafsir", "links"];

/**
 * What a run with no `--only` does.
 *
 * Just `hadith`. The default used to be every stage in STAGE_ORDER, which
 * after the graph was retired meant a default live run died on the first
 * verse before ever reaching the hadith it was invoked for — and the comment
 * above it still claimed the order was load-bearing and correct.
 */
const DEFAULT_STAGES: Stage[] = ["hadith"];

interface Options {
  dryRun: boolean;
  /**
   * Publish to SQS instead of applying directly.
   *
   * The direct path exists to seed a graph fast. This one exercises the real
   * delivery route — envelope, broker, long poll, validation, batched write —
   * which is the only way to find a mismatch between what a producer sends and
   * what the consumer expects. A dry run proves the contract agrees; this
   * proves the pipe does.
   *
   * Also how a deployed environment is seeded: the graph is on a private
   * subnet, so pushing events at the queue is the available route.
   */
  publishTo?: string | undefined;
  stages: Stage[];
  book?: string;
  edition?: string;
  limit?: number;
}

function parseArgs(argv: string[]): Options {
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const only = flag("only");
  const stages = only
    ? (only.split(",").map((s) => s.trim()) as Stage[])
    : DEFAULT_STAGES;

  for (const stage of stages) {
    if (!STAGE_ORDER.includes(stage)) {
      throw new Error(`unknown stage "${stage}" — expected one of ${STAGE_ORDER.join(", ")}`);
    }
  }

  const limit = flag("limit");
  const book = flag("book");
  const edition = flag("edition");
  const publishTo = flag("publish-to");
  return {
    dryRun: argv.includes("--dry-run"),
    ...(publishTo !== undefined ? { publishTo } : {}),
    // Re-sorted into dependency order even when the caller lists them
    // otherwise, because "--only links,quran" should still work.
    stages: STAGE_ORDER.filter((s) => stages.includes(s)),
    ...(book !== undefined ? { book } : {}),
    ...(edition !== undefined ? { edition } : {}),
    ...(limit !== undefined ? { limit: Number(limit) } : {}),
  };
}

/**
 * Per-stage tally. Rejections are counted by reason, not just totalled.
 *
 * `dispatched` deliberately is NOT called "applied". It counts events handed to
 * the handler, and the handler may legitimately decline one — a stale version,
 * or a dependency not yet present. On a replay every event is dispatched and
 * none is written, so a column labelled "applied" would report 6,236 writes
 * where the graph performed zero. Whether a write happened is the handler's
 * business and it logs it; this tally must not claim to know.
 */
interface Tally {
  read: number;
  built: number;
  dispatched: number;
  rejected: Map<string, number>;
}

const newTally = (): Tally => ({ read: 0, built: 0, dispatched: 0, rejected: new Map() });

function reject(tally: Tally, reason: string): void {
  // Reasons are bucketed by their first clause so that 284 variations of
  // "unresolvable language" collapse into one line rather than 284.
  const key = reason.split(/[:(]/)[0]!.trim();
  tally.rejected.set(key, (tally.rejected.get(key) ?? 0) + 1);
}

function report(stage: string, tally: Tally): void {
  const parts = [`read ${tally.read}`, `built ${tally.built}`];
  if (tally.dispatched > 0) parts.push(`dispatched ${tally.dispatched}`);
  console.log(`\n${stage}: ${parts.join(" · ")}`);
  if (tally.rejected.size > 0) {
    for (const [reason, n] of [...tally.rejected].sort((a, b) => b[1] - a[1])) {
      console.log(`  rejected ${String(n).padStart(6)}  ${reason}`);
    }
  }
}

const options = parseArgs(process.argv.slice(2));

const upstreamUrl = process.env.UPSTREAM_DATABASE_URL;
if (!upstreamUrl) {
  throw new Error(
    "UPSTREAM_DATABASE_URL is required — a read-only connection string for the " +
      "Hadith Translation database. Open a tunnel first (see the upstream repo's " +
      "scripts/ops/db-tunnel.sh) and point this at the forwarded port.",
  );
}

const sql = connectUpstream({ url: upstreamUrl });

/**
 * The publisher, when `--publish-to` is given.
 *
 * Batched at ten, the SQS hard limit for SendMessageBatch. The body is the
 * bare event — exactly what upstream's relay sends — so the consumer cannot
 * tell this apart from the production producer, which is the point.
 */
const publisher = options.publishTo
  ? await (async () => {
      const { SQSClient, SendMessageBatchCommand } = await import("@aws-sdk/client-sqs");
      const client = new SQSClient({
        region: process.env.AWS_REGION ?? "us-east-2",
        // Overridden only to reach LocalStack.
        ...(process.env.SQS_ENDPOINT ? { endpoint: process.env.SQS_ENDPOINT } : {}),
      });
      let sent = 0;
      let batch: { Id: string; MessageBody: string }[] = [];

      const flush = async () => {
        if (batch.length === 0) return;
        const out = await client.send(
          new SendMessageBatchCommand({ QueueUrl: options.publishTo!, Entries: batch }),
        );
        if (out.Failed?.length) {
          throw new Error(
            `SQS rejected ${out.Failed.length} message(s): ${out.Failed[0]?.Message ?? "?"}`,
          );
        }
        sent += out.Successful?.length ?? 0;
        batch = [];
      };

      return {
        async push(event: unknown) {
          batch.push({ Id: String(batch.length), MessageBody: JSON.stringify(event) });
          if (batch.length === 10) await flush();
        },
        async done() {
          await flush();
          return sent;
        },
      };
    })()
  : null;

// The corpus is only opened for a real run. A dry run should be possible with
// no database at all — it is the check someone runs before provisioning one.
const corpus = options.dryRun || options.publishTo
  ? null
  : createDb({ url: process.env.DATABASE_URL ?? "", maxConnections: 4 });

const log = (level: "info" | "warn" | "error", message: string, fields: object = {}) => {
  // Routine outcomes are the overwhelming majority of a backfill's log volume
  // and say nothing an operator needs; the tallies below carry that signal.
  if (level === "info" && /^(skipped|held)/.test(message)) return;
  if (level !== "info") console.error(JSON.stringify({ level, message, ...fields }));
};

async function main(): Promise<void> {
  console.log(options.dryRun ? "DRY RUN — nothing will be written\n" : "LIVE RUN\n");



  const apply = async (event: unknown, tally: Tally): Promise<void> => {
    if (publisher) {
      await publisher.push(event);
      tally.dispatched += 1;
      return;
    }
    if (!corpus) return;
    await handleEvent({ db: corpus.db, log }, event);
    tally.dispatched += 1;
  };

  for (const stage of options.stages) {
    const tally = newTally();

    if (stage === "quran") {
      for await (const row of streamVerses(sql)) {
        tally.read += 1;
        const built = buildVerseEvent(row);
        if (!built.ok) {
          reject(tally, built.reason);
          continue;
        }
        tally.built += 1;
        await apply(built.event, tally);
      }
      report("quran", tally);
    }

    if (stage === "hadith") {
      const total = await countPublishable(sql);
      const assessed = await loadGradeAssessedBooks(sql);
      console.log(
        `\nhadith: ${total} publishable upstream · ` +
          `grade-assessed books: ${assessed.size === 0 ? "none" : [...assessed].join(", ")}`,
      );
      for await (const row of streamTranslations(sql, {
        ...(options.book ? { book: options.book } : {}),
        ...(options.limit ? { limit: options.limit } : {}),
      })) {
        tally.read += 1;
        const built = buildTranslationEvent(row, assessed);
        if (!built.ok) {
          reject(tally, built.reason);
          continue;
        }
        tally.built += 1;
        await apply(built.event, tally);
      }
      report("hadith", tally);
    }

    if (stage === "tafsir") {
      for await (const row of streamTafsir(sql, {
        ...(options.edition ? { edition: options.edition } : {}),
        ...(options.limit ? { limit: options.limit } : {}),
      })) {
        tally.read += 1;
        const built = buildTafsirEvent(row);
        if (!built.ok) {
          reject(tally, built.reason);
          continue;
        }
        tally.built += 1;
        await apply(built.event, tally);
      }
      report("tafsir", tally);
    }

    if (stage === "links") {
      for await (const row of streamVerseHadithLinks(sql)) {
        tally.read += 1;
        const built = buildVerseHadithEvent(row);
        if (!built.ok) {
          reject(tally, built.reason);
          continue;
        }
        tally.built += 1;
        await apply(built.event, tally);
      }
      report("links", tally);
    }
  }
}

try {
  await main();
  if (publisher) {
    const sent = await publisher.done();
    console.log(`\npublished ${sent} message(s) to the queue`);
  }
} finally {
  await sql.end({ timeout: 5 });
  if (corpus) await corpus.close();
}
