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

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { isLoopback } from "./client.ts";

/**
 * Where the SQL migrations live.
 *
 * Two layouts have to work and **no single relative path satisfies both**:
 *
 *   bundled   /app/dist/migrate.js             ../drizzle    -> /app/drizzle
 *   source    packages/core/src/db/migrate.ts  ../../drizzle -> packages/core/drizzle
 *
 * This used to be `../../drizzle` alone, which is correct from source and
 * resolves to `/drizzle` in the container — outside the image entirely. The
 * failure does not mention the path: drizzle's migrator reads
 * `${folder}/meta/_journal.json` and reports "Can't find meta/_journal.json
 * file", which reads like missing migrations rather than a wrong directory.
 * It also happens *before* any database work, so it is not a connectivity
 * problem however much it looks like one.
 *
 * So probe both and take whichever actually holds the journal. `MIGRATIONS_DIR`
 * overrides for a layout neither anticipates.
 *
 * `fileURLToPath` rather than `URL.pathname`: pathname keeps percent-encoding,
 * so a repository path containing a space resolves to a directory that does
 * not exist.
 */
function resolveMigrationsFolder(): string {
  const override = process.env.MIGRATIONS_DIR?.trim();
  if (override) return override;

  const candidates = ["../drizzle", "../../drizzle"].map((relative) =>
    fileURLToPath(new URL(relative, import.meta.url)),
  );

  const found = candidates.find((dir) => existsSync(`${dir}/meta/_journal.json`));
  if (found) return found;

  throw new Error(
    "no migrations folder found - looked for meta/_journal.json in " +
      candidates.join(" and ") +
      ". Set MIGRATIONS_DIR, or check that infra/docker/Dockerfile still copies " +
      "packages/core/drizzle into the runtime stage.",
  );
}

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
  const migrationsFolder = resolveMigrationsFolder();
  console.log(JSON.stringify({ level: "info", message: "migrations folder", migrationsFolder }));
  await migrate(drizzle(sql), { migrationsFolder });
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
