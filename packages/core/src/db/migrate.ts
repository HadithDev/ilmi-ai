/**
 * Migration entrypoint.
 *
 * Run as a standalone ECS task *before* any service rolls, mirroring the
 * upstream pipeline. If it exits non-zero the deploy stops and the running
 * services keep serving the old code against the old schema — no
 * half-migrated state, and nobody runs migrations by hand in production.
 *
 * Built to `dist/migrate.js` and invoked by the `ilmi-migrate` task definition.
 */

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { isLoopback } from "./client.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

// A dedicated single connection: the migrator serialises anyway, and a pool
// here risks a second connection holding a lock the first is waiting on.
// Same TLS rule as the application connection. RDS requires it; a local
// container has none.
const sql = postgres(url, { max: 1, ssl: isLoopback(url) ? false : "require" });

try {
  console.log(JSON.stringify({ level: "info", message: "running migrations" }));
  // Resolved against this file rather than the working directory, so the
  // migration runs the same way from a package script, the repo root, and the
  // container where the bundle sits somewhere else entirely.
  await migrate(drizzle(sql), {
    migrationsFolder: new URL("../../drizzle", import.meta.url).pathname,
  });
  console.log(JSON.stringify({ level: "info", message: "migrations complete" }));
  await sql.end();
  process.exit(0);
} catch (error) {
  console.error(
    JSON.stringify({
      level: "error",
      message: "migration failed",
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  await sql.end();
  // Non-zero stops the deploy. This is the gate that keeps schema and code in
  // step, so it must never be softened into a warning.
  process.exit(1);
}
