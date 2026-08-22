/**
 * Postgres connection.
 *
 * Shares an RDS instance with the upstream system but uses its own database
 * and its own user. Not for tidiness: the upstream application logs its full
 * Sequelize config — including the database password — to CloudWatch on every
 * startup, so a shared credential is an already-exposed credential.
 */

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.ts";

export interface DbConfig {
  url: string;
  /**
   * Connections per process.
   *
   * Kept small on purpose. The instance is a `db.t4g.medium` shared with six
   * upstream services that each open up to 20, so the connection budget is
   * the scarce resource — and this workload is light, since the corpus lives
   * in Neo4j and this database only records conversations.
   */
  maxConnections?: number;
}

/**
 * Is this database on the local machine?
 *
 * Exported so the migration entrypoint, which opens its own connection, uses
 * the same rule. Duplicating it once already produced a migration that could
 * not run locally.
 *
 * Used only to relax the TLS requirement. Anything that is not plainly
 * loopback is treated as remote and must present a valid certificate — a
 * hostname that merely looks local does not qualify.
 */
export function isLoopback(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

export function createDb(config: DbConfig) {
  const sql = postgres(config.url, {
    max: config.maxConnections ?? 10,
    // RDS enforces TLS (`rds.force_ssl=1`), and certificates are verified
    // against the system CA store — the upstream app sets `PGSSLMODE=no-verify`,
    // which encrypts without authenticating the server; that is not copied here.
    //
    // A local Postgres container has no TLS at all, so requiring it would make
    // development impossible. The exemption is limited to loopback, which
    // cannot be reached across a network.
    ssl: isLoopback(config.url) ? false : "require",
    idle_timeout: 30,
    connect_timeout: 10,
  });

  return {
    db: drizzle(sql, { schema }),
    /** Drain the pool on shutdown so in-flight queries finish. */
    close: () => sql.end({ timeout: 5 }),
  };
}

export type Database = ReturnType<typeof createDb>["db"];
