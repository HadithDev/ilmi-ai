/**
 * The allowance arithmetic and the day boundary.
 *
 * The database side is exercised through a stub `select` chain rather than a
 * real Postgres: what is worth pinning here is the behaviour around the
 * number — the boundary, the refusal, the clamp — not drizzle's ability to
 * run a SUM.
 */

import { describe, expect, test } from "bun:test";
import type { Database } from "../db/client.ts";
import {
  DailyLimitError,
  allowanceFor,
  assertWithinDailyTokens,
  dayStart,
  tokensUsedToday,
} from "./ceiling.ts";

/** A db whose one query answers with the given total. */
function dbReturning(total: number): Database {
  const result = Promise.resolve([{ total }]);
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: () => result,
  };
  return { select: () => chain } as unknown as Database;
}

const owner = { kind: "external", subject: "mt:7" } as const;

describe("dayStart", () => {
  test("is UTC midnight, whatever time of day it is", () => {
    expect(dayStart(new Date("2026-12-12T23:59:59.999Z")).toISOString()).toBe(
      "2026-12-12T00:00:00.000Z",
    );
    expect(dayStart(new Date("2026-12-12T00:00:00.000Z")).toISOString()).toBe(
      "2026-12-12T00:00:00.000Z",
    );
  });
});

describe("tokensUsedToday", () => {
  test("reports what the ledger sums to", async () => {
    expect(await tokensUsedToday(dbReturning(1234), owner)).toBe(1234);
  });

  test("no messages today is zero, not null", async () => {
    // SUM over no rows is NULL in Postgres; the query coalesces, and this is
    // the shape that reaches the caller if it ever stops doing so.
    const db = { select: () => ({ from: () => ({ innerJoin: () => ({ where: () => Promise.resolve([]) }) }) }) } as unknown as Database;
    expect(await tokensUsedToday(db, owner)).toBe(0);
  });
});

describe("allowanceFor", () => {
  const now = new Date("2026-12-12T09:30:00.000Z");

  test("remaining is the limit less what was spent", async () => {
    const allowance = await allowanceFor(dbReturning(20_000), owner, 60_000, now);
    expect(allowance).toMatchObject({ limit: 60_000, used: 20_000, remaining: 40_000 });
  });

  test("overspending clamps at zero rather than going negative", async () => {
    // Reachable in normal use: the cost of an answer is only known after it
    // is written, so the last question of the day can overshoot.
    const allowance = await allowanceFor(dbReturning(61_000), owner, 60_000, now);
    expect(allowance.remaining).toBe(0);
  });

  test("resets at the next UTC midnight", async () => {
    const allowance = await allowanceFor(dbReturning(0), owner, 60_000, now);
    expect(allowance.resetsAt.toISOString()).toBe("2026-12-13T00:00:00.000Z");
  });
});

describe("assertWithinDailyTokens", () => {
  test("lets a question through while anything remains", async () => {
    const allowance = await assertWithinDailyTokens(dbReturning(59_999), owner, 60_000);
    expect(allowance.remaining).toBe(1);
  });

  test("refuses once the allowance is exactly spent", async () => {
    // Exactly at the limit is refused, not allowed: `remaining <= 0`. One
    // token of slack would be an off-by-one nobody would ever notice.
    expect(assertWithinDailyTokens(dbReturning(60_000), owner, 60_000)).rejects.toThrow(
      DailyLimitError,
    );
  });

  test("the refusal says when it lifts, and mentions upgrading", async () => {
    try {
      await assertWithinDailyTokens(dbReturning(99_999), owner, 60_000, new Date("2026-12-12T12:00:00Z"));
      throw new Error("should have refused");
    } catch (error) {
      expect(error).toBeInstanceOf(DailyLimitError);
      const limit = error as DailyLimitError;
      expect(limit.code).toBe("daily_token_limit");
      expect(limit.resetsAt.toISOString()).toBe("2026-12-13T00:00:00.000Z");
      expect(limit.message).toContain("upgrade");
      expect(limit.used).toBe(99_999);
    }
  });
});
