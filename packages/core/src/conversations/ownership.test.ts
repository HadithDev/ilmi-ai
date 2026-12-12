/**
 * Ownership is the isolation boundary, so it is tested on the SQL it builds
 * rather than on a fake that would agree with whatever the code did.
 *
 * `.toSQL()` compiles the query without a connection, which is what lets this
 * run as a unit test. What it proves is narrow and exactly the thing that
 * broke: that the predicate names both columns, and that the owner's value is
 * actually bound into it.
 */

import { describe, expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { conversations } from "../db/schema.ts";
import { ownedBy, ownerColumns } from "./ownership.ts";

// Never connects: `.toSQL()` compiles, it does not execute.
const db = drizzle(postgres("postgres://unused/unused", { max: 1 }));

function whereFor(owner: Parameters<typeof ownedBy>[0]) {
  return db.select().from(conversations).where(ownedBy(owner)).toSQL();
}

describe("ownedBy", () => {
  test("an Ilmi user is scoped by user_id, and excludes channel rows", () => {
    const { sql, params } = whereFor({ kind: "user", userId: "u-1" });
    expect(sql).toContain('"user_id" = ');
    expect(sql).toContain('"external_subject" is null');
    expect(params).toContain("u-1");
  });

  test("a channel subject is scoped by external_subject, and excludes user rows", () => {
    const { sql, params } = whereFor({ kind: "external", subject: "mt:42" });
    expect(sql).toContain('"external_subject" = ');
    expect(sql).toContain('"user_id" is null');
    expect(params).toContain("mt:42");
  });

  test("the two never produce the same predicate", () => {
    // The regression this guards: a lookup that matched on the conversation
    // id alone compiled to the same SQL whoever was asking.
    const user = whereFor({ kind: "user", userId: "mt:42" });
    const channel = whereFor({ kind: "external", subject: "mt:42" });
    expect(user.sql).not.toBe(channel.sql);
  });
});

describe("ownerColumns", () => {
  test("writes exactly one owner, and nulls the other", () => {
    expect(ownerColumns({ kind: "user", userId: "u-1" })).toEqual({
      userId: "u-1",
      externalSubject: null,
    });
    expect(ownerColumns({ kind: "external", subject: "mt:42" })).toEqual({
      userId: null,
      externalSubject: "mt:42",
    });
  });
});
