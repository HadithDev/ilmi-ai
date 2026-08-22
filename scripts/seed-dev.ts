/**
 * Create a local development account.
 *
 * There is no public sign-up route, so this is how a developer gets a login.
 * Refuses to run against anything but a local database — seeding a known
 * credential into a shared environment is how a development password ends up
 * in production.
 *
 *   bun run scripts/seed-dev.ts
 */

import { createDb, createUser, normaliseEmail, schema } from "@ilmi/core";
import { eq } from "drizzle-orm";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Copy .env.example to .env first.");
  process.exit(1);
}

const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
  console.error(`Refusing to seed a non-local database (${host}).`);
  process.exit(1);
}

const EMAIL = process.env.SEED_EMAIL ?? "dev@ilmi.local";
const PASSWORD = process.env.SEED_PASSWORD ?? "ilmi-dev-password";

const { db, close } = createDb({ url, maxConnections: 1 });

try {
  const [existing] = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.email, normaliseEmail(EMAIL)))
    .limit(1);

  if (existing) {
    console.log(`Account already exists: ${EMAIL}`);
  } else {
    await createUser(db, { email: EMAIL, password: PASSWORD, displayName: "Developer" });
    console.log(`Created account: ${EMAIL}`);
  }

  console.log(`\n  email     ${EMAIL}\n  password  ${PASSWORD}\n`);
} finally {
  await close();
}
