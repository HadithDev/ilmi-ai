/**
 * Where asked questions come from. Each source yields questions one at a time
 * and stores nothing; the harvest owns the database.
 *
 * Only licence-clean sources (Ahmad, 2026-12-13): Islam Stack Exchange is
 * CC BY-SA, and the Hugging Face sets are published datasets. Reddit is
 * deliberately absent — its free API tier is non-commercial only. Ilmi's own
 * conversations are absent too: too few people use it yet to say anything.
 * See adr-021.
 */

import { decodeEntities, type CollectedQuestion } from "./text.ts";

export interface QuestionSource {
  readonly name: string;
  collect(limit: number): AsyncGenerator<CollectedQuestion>;
}

/** A polite pause between pages: none of these hosts is ours. */
const PAGE_PAUSE_MS = 400;
const REQUEST_TIMEOUT_MS = 30_000;

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

type FetchJson = (url: string) => Promise<any>;

export const fetchJson: FetchJson = async (url) => {
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "ilmi-question-bank" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
};

/**
 * Islam Stack Exchange, newest first, walked back in time.
 *
 * View counts are why this source is worth having: no other source says so
 * directly how many people wanted an answer. Ranking is ours, so the order of
 * collection does not matter — only that it reaches every question.
 *
 * ⚠️ Without a key the API refuses any page past 25 with a 400 (2,500
 * questions). The first live harvest, 2026-12-17, stopped exactly there. So
 * after page 25 the walk restarts at page 1 with `todate` set to the oldest
 * question seen, and ids already yielded are skipped. Newest-first by creation
 * date always moves on; votes would not, because thousands share a score.
 * About 170 requests cover the site, inside the 300 a day allowed per IP.
 * The API's `backoff` field is an order, not advice.
 */
export class StackExchangeSource implements QuestionSource {
  readonly name = "stackexchange";
  constructor(
    private readonly key = "",
    private readonly get: FetchJson = fetchJson,
    private readonly wait = pause,
  ) {}

  async *collect(limit: number): AsyncGenerator<CollectedQuestion> {
    const seen = new Set<string>();
    let todate: number | null = null;
    let page = 1;
    while (seen.size < limit) {
      const params = new URLSearchParams({
        site: "islam", order: "desc", sort: "creation", pagesize: "100", page: String(page),
      });
      if (todate !== null) params.set("todate", String(todate));
      if (this.key) params.set("key", this.key);
      const data = await this.get(`https://api.stackexchange.com/2.3/questions?${params}`);
      let oldest: number | null = null;
      let fresh = 0;
      for (const q of data?.items ?? []) {
        if (typeof q?.creation_date === "number") oldest = oldest === null ? q.creation_date : Math.min(oldest, q.creation_date);
        const item = stackExchangeItem(q);
        if (!item || seen.has(item.sourceId) || seen.size >= limit) continue;
        seen.add(item.sourceId);
        fresh++;
        yield item;
      }
      if (!data?.has_more) break;
      // Stopping quietly here would look like a complete pass, and a complete
      // pass deletes every stored question it did not see — most of the site.
      // An exhausted quota is a failure: the harvest keeps what it has.
      if (data?.quota_remaining === 0) throw new Error("Stack Exchange daily quota exhausted (300 a day per IP without a key)");
      if (page < MAX_ANONYMOUS_PAGE) {
        page++;
      } else {
        // A restart that finds nothing new would loop forever; stop instead.
        if (oldest === null || (todate !== null && oldest >= todate && fresh === 0)) break;
        todate = oldest;
        page = 1;
      }
      await this.wait(Math.max(PAGE_PAUSE_MS, (Number(data?.backoff) || 0) * 1000));
    }
  }
}

/** The last page the Stack Exchange API serves without a key or token. */
export const MAX_ANONYMOUS_PAGE = 25;

export function stackExchangeItem(q: any): CollectedQuestion | null {
  if (!q?.question_id || !q?.title) return null;
  return {
    source: "stackexchange",
    sourceId: String(q.question_id),
    url: typeof q.link === "string" ? q.link : `https://islam.stackexchange.com/q/${q.question_id}`,
    question: decodeEntities(String(q.title)),
    language: "en",
    topics: Array.isArray(q.tags) ? q.tags.filter((t: unknown) => typeof t === "string") : [],
    askedAt: q.creation_date ? new Date(q.creation_date * 1000) : null,
    score: num(q.score),
    answers: num(q.answer_count),
    views: num(q.view_count),
  };
}

/**
 * A published Hugging Face dataset, through the datasets-server API.
 *
 * Column names differ between sets and could not be checked from where this
 * was written (huggingface.co is outside the dev sandbox's allowlist), so the
 * question column is found by name at run time: an exact `question`/`title`,
 * else the first column whose name contains "question". A set with none is
 * reported and skipped, never guessed at.
 *
 * Only the question and a link are kept. These sets were scraped from fatwa
 * sites whose answers are their authors' work; the bank never stores them.
 */
export class HuggingFaceSource implements QuestionSource {
  readonly name: string;
  constructor(
    private readonly dataset: string,
    private readonly get: FetchJson = fetchJson,
    private readonly wait = pause,
  ) {
    this.name = `huggingface:${dataset}`;
  }

  async *collect(limit: number): AsyncGenerator<CollectedQuestion> {
    const base = "https://datasets-server.huggingface.co";
    const splits = await this.get(`${base}/splits?dataset=${encodeURIComponent(this.dataset)}`);
    // The first live harvest (2026-12-17) collected 0 rows here and reported
    // no error. An empty answer is a failure to explain, not an empty dataset.
    if (!splits?.splits?.length) {
      throw new Error(`datasets-server lists no splits: ${JSON.stringify(splits).slice(0, 300)}`);
    }
    let yielded = 0;
    for (const { config, split } of splits.splits) {
      for (let offset = 0; yielded < limit; offset += 100) {
        const params = new URLSearchParams({
          dataset: this.dataset, config, split, offset: String(offset), length: "100",
        });
        const page = await this.get(`${base}/rows?${params}`);
        const rows: any[] = page?.rows ?? [];
        if (!rows.length) {
          if (offset === 0) throw new Error(`${config}/${split} returned no rows: ${JSON.stringify(page).slice(0, 300)}`);
          break;
        }
        const columns = pickColumns(rows[0]?.row ?? {});
        if (!columns.question) {
          throw new Error(
            `${config}/${split} has no question column (columns: ${Object.keys(rows[0]?.row ?? {}).join(", ")})`,
          );
        }
        for (const { row_idx, row } of rows) {
          if (yielded >= limit) break;
          const item = huggingFaceItem(this.name, config, split, row_idx, row, columns);
          if (item) {
            yielded++;
            yield item;
          }
        }
        if (rows.length < 100) break;
        await this.wait(PAGE_PAUSE_MS);
      }
    }
  }
}

const LANGUAGE_CONFIG = /^(en|ur|ar|eng|urd|ara|english|urdu|arabic)$/i;

export interface Columns {
  question: string | undefined;
  url: string | undefined;
  language: string | undefined;
  topic: string | undefined;
  id: string | undefined;
}

export function pickColumns(row: Record<string, unknown>): Columns {
  const keys = Object.keys(row);
  const find = (exact: string[], contains?: string) =>
    keys.find((k) => exact.includes(k.toLowerCase())) ??
    (contains ? keys.find((k) => k.toLowerCase().includes(contains)) : undefined);
  return {
    question: find(["question", "title", "question_title"], "question"),
    url: find(["url", "link", "source_url"]),
    language: find(["language", "lang"]),
    topic: find(["category", "topic", "categories", "section"]),
    id: find(["id", "question_id", "qid"]),
  };
}

export function huggingFaceItem(
  source: string,
  config: string,
  split: string,
  rowIdx: number,
  row: Record<string, any>,
  c: Columns,
): CollectedQuestion | null {
  const question = c.question ? row[c.question] : null;
  if (typeof question !== "string" || !question.trim()) return null;
  const topic = c.topic ? row[c.topic] : null;
  const url = c.url ? row[c.url] : null;
  const ownId = c.id ? row[c.id] : null;
  const label = c.language && typeof row[c.language] === "string" ? row[c.language] : null;
  return {
    source,
    // The row's own id survives a re-upload that reorders rows; its index does not.
    sourceId: ownId != null && ownId !== "" ? `${config}/${ownId}` : `${config}/${split}/${rowIdx}`,
    url: typeof url === "string" && /^https?:\/\//.test(url) ? url : null,
    question,
    // A config named after a language ("en", "ar") is the next best label.
    // Only then: the second harvest (2026-12-17) passed `default` through as a
    // label, which reads as "a language we do not keep", and all 3,355 rows of
    // minhalvp/islamqa were dropped. Anything else leaves the script to decide.
    language: label ?? (LANGUAGE_CONFIG.test(config) ? config : null),
    topics: Array.isArray(topic)
      ? topic.filter((t): t is string => typeof t === "string")
      : typeof topic === "string" && topic.trim()
        ? [topic.trim()]
        : [],
    askedAt: null,
  };
}

function num(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? Math.trunc(n) : null;
}
