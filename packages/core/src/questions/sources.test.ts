import { describe, expect, it } from "bun:test";
import { HuggingFaceSource, StackExchangeSource, huggingFaceItem, pickColumns, stackExchangeItem } from "./sources.ts";

const noWait = async () => {};

describe("question sources", () => {
  it("maps a Stack Exchange question and keeps no author", () => {
    const item = stackExchangeItem({
      question_id: 42, title: "Is &quot;vaping&quot; haram?", link: "https://islam.stackexchange.com/questions/42/x",
      tags: ["smoking"], score: 12, answer_count: 3, view_count: 4000, creation_date: 1_400_000_000,
      owner: { display_name: "someone" },
    });
    expect(item).toMatchObject({ source: "stackexchange", sourceId: "42", question: 'Is "vaping" haram?', views: 4000, language: "en" });
    expect(JSON.stringify(item)).not.toContain("someone");
    expect(stackExchangeItem({ title: "no id" })).toBeNull();
  });

  it("pages Stack Exchange until has_more is false, and obeys backoff", async () => {
    const waits: number[] = [];
    const pages = [
      { items: [{ question_id: 1, title: "Can I pray sitting?", creation_date: 200 }], has_more: true, backoff: 5 },
      { items: [{ question_id: 2, title: "Is zakat due on a car?", creation_date: 100 }], has_more: false },
    ];
    const urls: string[] = [];
    const src = new StackExchangeSource("", async (u) => (urls.push(u), pages.shift()), async (ms) => void waits.push(ms));
    const got = [];
    for await (const q of src.collect(10)) got.push(q.sourceId);
    expect(got).toEqual(["1", "2"]);
    expect(waits).toEqual([5000]);
    expect(urls[1]).toContain("page=2");
  });

  it("restarts at page 1 with todate after page 25, skipping repeats", async () => {
    const urls: string[] = [];
    // Each page holds one question; page 25 of the first walk is at t=1000.
    const get = async (u: string) => {
      urls.push(u);
      const page = Number(new URL(u).searchParams.get("page"));
      const todate = new URL(u).searchParams.get("todate");
      if (!todate) return { items: [{ question_id: page, title: `Question number ${page}?`, creation_date: 2000 - page * 40 }], has_more: true };
      // The restart repeats the boundary question, then finds older ones.
      if (page === 1) return { items: [{ question_id: 25, title: "Question number 25?", creation_date: 1000 }, { question_id: 99, title: "An older question?", creation_date: 900 }], has_more: false };
      return { items: [], has_more: false };
    };
    const got = [];
    for await (const q of new StackExchangeSource("", get, noWait).collect(1000)) got.push(q.sourceId);
    expect(got.length).toBe(26);
    expect(got.at(-1)).toBe("99");
    expect(urls[25]).toContain("todate=1000");
    expect(urls[25]).toContain("page=1");
  });

  it("fails rather than ending quietly when the quota runs out mid-walk", async () => {
    const get = async () => ({ items: [{ question_id: 1, title: "Can I pray sitting?", creation_date: 5 }], has_more: true, quota_remaining: 0 });
    const src = new StackExchangeSource("", get, noWait);
    await expect((async () => { for await (const _ of src.collect(10)); })()).rejects.toThrow("quota exhausted");
  });

  it("explains an empty Hugging Face answer instead of reporting zero rows", async () => {
    const src = new HuggingFaceSource("a/b", async () => ({ error: "viewer disabled" }), noWait);
    await expect((async () => { for await (const _ of src.collect(5)); })()).rejects.toThrow("viewer disabled");
  });

  it("finds the question column whatever the dataset calls it", () => {
    expect(pickColumns({ Question: "q", "Full Answer": "a" }).question).toBe("Question");
    expect(pickColumns({ original_question: "q" }).question).toBe("original_question");
    expect(pickColumns({ text: "x" }).question).toBeUndefined();
  });

  it("keeps the question and link, never the answer", () => {
    const row = { Question: "Can I combine prayers when travelling?", "Full Answer": "Long scholarly answer", url: "https://islamqa.info/en/1", language: "en" };
    const item = huggingFaceItem("huggingface:x/y", "default", "train", 7, row, pickColumns(row));
    expect(item).toMatchObject({ sourceId: "default/train/7", url: "https://islamqa.info/en/1", language: "en" });
    expect(JSON.stringify(item)).not.toContain("scholarly");
  });

  it("does not mistake a config named default for a language", () => {
    const row = { Question: "Can I combine prayers when travelling?" };
    expect(huggingFaceItem("s", "default", "train", 0, row, pickColumns(row))!.language).toBeNull();
    expect(huggingFaceItem("s", "ur", "train", 0, row, pickColumns(row))!.language).toBe("ur");
  });

  it("fails loudly on a dataset with no question column rather than guessing", async () => {
    const get = async (u: string) =>
      u.includes("/splits") ? { splits: [{ config: "default", split: "train" }] } : { rows: [{ row_idx: 0, row: { text: "x" } }] };
    const src = new HuggingFaceSource("a/b", get, noWait);
    await expect((async () => { for await (const _ of src.collect(5)); })()).rejects.toThrow("no question column");
  });
});
