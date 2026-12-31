/**
 * The channel's front door.
 *
 * Every route here is reachable only through `authenticate`, and a mistake in
 * it is not a broken feature but one Muslim Tube user reading another's
 * conversations. So it is tested on its own, exhaustively, rather than
 * incidentally through a route.
 */

import { describe, expect, test } from "bun:test";
import { authenticate, limitForPlan, parsePlan } from "./muslimtube.ts";

const KEY = "s3cret-service-key";
const bearer = (value: string) => `Bearer ${value}`;

describe("authenticate", () => {
  test("accepts the configured key with a namespaced subject", () => {
    expect(authenticate(bearer(KEY), "mt:42", KEY)).toEqual({
      kind: "external",
      subject: "mt:42",
    });
  });

  test("refuses everything when no key is configured", () => {
    // The default state of a new environment. Treating "no key configured" as
    // "no key required" would open every conversation in the system to anyone
    // who found the URL.
    expect(authenticate(bearer(KEY), "mt:42", undefined)).toBeNull();
    expect(authenticate(bearer(""), "mt:42", "")).toBeNull();
  });

  test("refuses a wrong key, including a prefix of the right one", () => {
    expect(authenticate(bearer("wrong"), "mt:42", KEY)).toBeNull();
    expect(authenticate(bearer(KEY.slice(0, -1)), "mt:42", KEY)).toBeNull();
    expect(authenticate(bearer(`${KEY}x`), "mt:42", KEY)).toBeNull();
  });

  test("refuses a missing or malformed Authorization header", () => {
    expect(authenticate(undefined, "mt:42", KEY)).toBeNull();
    expect(authenticate(KEY, "mt:42", KEY)).toBeNull(); // no "Bearer "
    expect(authenticate(`Basic ${KEY}`, "mt:42", KEY)).toBeNull();
  });

  test("refuses a valid key with no subject", () => {
    // A request with the key and no subject is not an anonymous Muslim Tube
    // user; it is a request that could read anybody's history.
    expect(authenticate(bearer(KEY), undefined, KEY)).toBeNull();
    expect(authenticate(bearer(KEY), "   ", KEY)).toBeNull();
  });

  test("refuses a subject outside this channel's namespace", () => {
    // Without the prefix check, a numeric Telegram chat id and a numeric
    // Muslim Tube user id are the same subject.
    expect(authenticate(bearer(KEY), "42", KEY)).toBeNull();
    expect(authenticate(bearer(KEY), "tg:42", KEY)).toBeNull();
  });

  test("refuses the bare prefix, which would be one shared owner", () => {
    expect(authenticate(bearer(KEY), "mt:", KEY)).toBeNull();
  });

  test("keeps the namespace on the subject it returns", () => {
    // The stored value must stay namespaced; stripping it here is what would
    // let two channels collide in the database.
    const owner = authenticate(bearer(KEY), "mt:42", KEY);
    expect(owner).toEqual({ kind: "external", subject: "mt:42" });
  });
});

describe("parsePlan", () => {
  test("reads the three plans by exact name", () => {
    expect(parsePlan("free")).toBe("free");
    expect(parsePlan("plus")).toBe("plus");
    expect(parsePlan("unlimited")).toBe("unlimited");
  });

  test("fails closed to free on anything else", () => {
    // A Muslim Tube deploy without the header, or with a typo in it, must not
    // hand every reader an unlimited allowance.
    expect(parsePlan(undefined)).toBe("free");
    expect(parsePlan("")).toBe("free");
    expect(parsePlan("Unlimited")).toBe("free");
    expect(parsePlan(" unlimited")).toBe("free");
    expect(parsePlan("admin")).toBe("free");
  });
});

describe("limitForPlan", () => {
  const env = { MUSLIMTUBE_DAILY_TOKENS: 60_000, MUSLIMTUBE_PLUS_DAILY_TOKENS: 500_000 };

  test("maps each plan to its own limit, and unlimited to none", () => {
    expect(limitForPlan("free", env)).toBe(60_000);
    expect(limitForPlan("plus", env)).toBe(500_000);
    expect(limitForPlan("unlimited", env)).toBeNull();
  });
});
