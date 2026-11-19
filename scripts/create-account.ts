/**
 * Create an Ilmi account.
 *
 * There is no public sign-up route — deliberately, since opening registration
 * on a religious answering service is a product decision with moderation
 * consequences. So an operator makes accounts, and this is how.
 *
 * Distinct from `seed-dev.ts`, which exists for local work and hardcodes a
 * known password. That script refuses any non-local host for exactly the right
 * reason: a development credential must never reach a shared environment. This
 * one is the opposite trade — it will write to a real database, and therefore
 * refuses to use a password anyone could guess:
 *
 *   - no default password. One is generated unless you supply one.
 *   - a supplied password must be at least 16 characters.
 *   - the password is printed ONCE, to be moved into a password manager.
 *
 *   DATABASE_URL=postgres://... bun run scripts/create-account.ts you@example.com
 *   DATABASE_URL=... ILMI_PASSWORD='...' bun run scripts/create-account.ts you@example.com
 *
 * Reaching the deployed database means the SSH tunnel — RDS is not public. The
 * host is then `localhost`, which is why this script cannot use locality as a
 * safety signal the way `seed-dev.ts` does, and uses password strength instead.
 */

import { createDb, createUser, normaliseEmail, schema } from "@ilmi/core";
import { eq } from "drizzle-orm";

const email = process.argv[2];
if (!email || !email.includes("@")) {
  console.error("usage: bun run scripts/create-account.ts <email>");
  process.exit(2);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(2);
}

/** 24 url-safe characters from the CSPRNG. Comfortably past the 12 that
 *  `createUser` enforces, and past the 16 this script insists on. */
function generated(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replace(/[+/=]/g, "").slice(0, 24);
}

const supplied = process.env.ILMI_PASSWORD;
if (supplied && supplied.length < 16) {
  console.error(`ILMI_PASSWORD is ${supplied.length} characters; this script requires 16.`);
  process.exit(2);
}
const password = supplied ?? generated();

const { db, close } = createDb({ url, maxConnections: 1 });

try {
  const [existing] = await db
    .select({ id: schema.users.id, email: schema.users.email })
    .from(schema.users)
    .where(eq(schema.users.email, normaliseEmail(email)))
    .limit(1);

  if (existing && process.env.ILMI_RESET === "1") {
    // Opt-in, because there is no password-change route in the interface yet:
    // without this, a generated password is permanent. Gated on an explicit
    // env var so a repeated create can never silently rotate a credential
    // somebody is relying on.
    await db
      .update(schema.users)
      .set({ passwordHash: await Bun.password.hash(password) })
      .where(eq(schema.users.id, existing.id));
    console.log(`\n  Reset the password for ${existing.email}\n`);
    console.log(`    password  ${password}`);
    console.log(`\n  Every existing session stays valid — sessions are rows, not`);
    console.log(`  derived from the password. Sign out elsewhere if that matters.\n`);
  } else if (existing) {
    // Not an error, and deliberately NOT a reset — silently changing an
    // existing account's credential from a create command is how someone
    // loses access without being told why.
    console.log(`\n  Account already exists: ${existing.email}`);
    console.log(`  Nothing changed. Re-run with ILMI_RESET=1 to set a new password.\n`);
  } else {
    await createUser(db, { email, password, displayName: email.split("@")[0]! });
    console.log(`\n  Created account on ${new URL(url).pathname.slice(1)}\n`);
    console.log(`    email     ${normaliseEmail(email)}`);
    console.log(`    password  ${password}`);
    console.log(`\n  Shown once. Move it into a password manager, then change it.\n`);
  }
} finally {
  await close();
};
