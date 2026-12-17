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
 * Islam Stack Exchange, most-voted first.
 *
 * View counts are why this source is worth having: no other source says so
 * directly how many people wanted an answer. Without a key the API allows 300
 * requests a day per IP, enough for the whole site at 100 a page. The API's
 * `backoff` field is an order, not advice — ignoring it gets the IP throttled.
 */
export class StackExchangeSource implements QuestionSource {
  readonly name = "stackexchange";
  constructor(
    private readonly key = "",
    private readonly get: FetchJson = fetchJson,
    private readonly wait = pause,
  ) {}

  async *collect(limit: number): AsyncGenerator<CollectedQuestion> {
    let yielded = 0;
    for (let page = 1; yielded < limit; page++) {
      const params = new URLSearchParams({
        site: "islam", order: "desc", sort: "votes", pagesize: "100", page: String(page),
      });
      if (this.key) params.set("key", this.key);
      const data = await this.get(`https://api.stackexchange.com/2.3/questions?${params}`);
      for (const q of data?.items ?? []) {
        if (yielded >= limit) break;
        const item = stackExchangeItem(q);
        if (item) {
          yielded++;
          yield item;
        }
      }
      if (!data?.has_more || data?.quota_remaining === 0) break;
      await this.wait(Math.max(PAGE_PAUSE_MS, (Number(data?.backoff) || 0) * 1000));
    }
  }
}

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
    let yielded = 0;
    for (const { config, split } of splits?.splits ?? []) {
      for (let offset = 0; yielded < limit; offset += 100) {
        const params = new URLSearchParams({
          dataset: this.dataset, config, split, offset: String(offset), length: "100",
        });
        const page = await this.get(`${base}/rows?${params}`);
        const rows: any[] = page?.rows ?? [];
        if (!rows.length) break;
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
    language: label ?? config,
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
