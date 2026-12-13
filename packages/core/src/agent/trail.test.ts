import { describe, expect, it } from "bun:test";
import type { AgentStep } from "@ilmi/contracts";
import { createLiveQueue, createTrail } from "./trail.ts";

describe("createTrail", () => {
  it("emits a step when it starts and again when it closes, under one id", () => {
    const seen: AgentStep[] = [];
    let t = 1000;
    const trail = createTrail((s) => seen.push(s), () => t);
    t = 1010;
    const step = trail.start("search", "Searching", ["“q”"]);
    t = 1250;
    step.done("Found 2 narrations", ["Bukhari 1"]);
    expect(seen.map((s) => [s.id, s.state])).toEqual([["search-1", "running"], ["search-1", "done"]]);
    expect(seen[1]).toMatchObject({ startedMs: 10, durationMs: 240, detail: ["Bukhari 1"] });
  });

  it("numbers repeated kinds and closes a step only once", () => {
    const trail = createTrail(() => {});
    trail.start("judge", "a").done("first");
    const second = trail.start("judge", "b");
    second.done("kept");
    second.fail("ignored");
    expect(trail.steps().map((s) => [s.id, s.title, s.state])).toEqual([
      ["judge-1", "first", "done"],
      ["judge-2", "kept", "done"],
    ]);
  });

  it("drops blank detail lines, which is how optional facts are left out", () => {
    const trail = createTrail(() => {});
    trail.start("route", "r").done("d", ["", "  ", "reason"]);
    expect(trail.steps()[0]!.detail).toEqual(["reason"]);
  });
});

describe("createLiveQueue", () => {
  it("yields items as they are pushed, before the work finishes", async () => {
    const q = createLiveQueue<number>();
    const order: string[] = [];
    const work = (async () => {
      q.push(1);
      await Bun.sleep(5);
      order.push("between");
      q.push(2);
      await Bun.sleep(5);
    })();
    for await (const n of q.until(work)) order.push(`got ${n}`);
    expect(order).toEqual(["got 1", "between", "got 2"]);
  });

  it("does not rethrow the work's error; the caller awaits it", async () => {
    const q = createLiveQueue<number>();
    const work = Promise.reject(new Error("boom"));
    const got: number[] = [];
    for await (const n of q.until(work)) got.push(n);
    expect(got).toEqual([]);
    await expect(work).rejects.toThrow("boom");
  });
});
