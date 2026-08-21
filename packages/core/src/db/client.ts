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

export function createDb(config: DbConfig) {
  const sql = postgres(config.url, {
    max: config.maxConnections ?? 10,
    // RDS enforces TLS (`rds.force_ssl=1`). Certificates are verified against
    // the system CA store — the upstream app sets `PGSSLMODE=no-verify`, which
    // encrypts without authenticating the server, and that is not copied here.
    ssl: "require",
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
