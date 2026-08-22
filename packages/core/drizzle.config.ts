import type { Config } from "drizzle-kit";

/**
 * Migration generation.
 *
 * Migrations are generated from the schema and committed, never applied from a
 * developer's machine. The deploy pipeline runs them as a standalone ECS task
 * before any service rolls, so a failed migration stops the deploy with the
 * old code still serving the old schema.
 */
export default {
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
} satisfies Config;
