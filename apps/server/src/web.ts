/**
 * Serving the browser client from the API's own origin.
 *
 * `apps/web` sets `BASE = "/v1"` — a relative path, on the stated assumption
 * that the client and the API share an origin in production. Nothing made
 * that true: the Dockerfile bundled four Bun entrypoints and never built the
 * SPA, so `ilmi.hadithtranslation.com/` answered `{"code":"not_found"}` while
 * every API route worked. The assumption was correct and simply unimplemented.
 *
 * Same origin also avoids the CORS-with-credentials problem the comment in
 * `app.ts` describes: sessions live in an httpOnly cookie, `*` is invalid with
 * credentials, and an allow-list of frontend origins is one more thing to keep
 * in step with reality. A single origin needs none of it.
 *
 * ── Why this is conditional ─────────────────────────────────────────────────
 * The directory is absent in development, where Vite serves the client on
 * 5173 and proxies `/v1` here. Mounting a static handler rooted at a missing
 * directory would turn every unmatched path into a 500 rather than a 404. So
 * the mount is skipped when there is nothing to serve, and says so once at
 * boot — silence either way would leave you guessing which mode you are in.
 */

import { statSync } from "node:fs";
import { serveStatic } from "hono/bun";
import type { Hono } from "hono";
import type { AppEnv } from "./app.ts";

/**
 * Paths the SPA fallback must never answer for.
 *
 * The API prefixes are here because a *matched* route wins anyway, but an
 * unmatched one under a known prefix (`/v1/bogus`, a typo in a client call)
 * would otherwise be handed `index.html` with status 200 — and a JSON client
 * receiving HTML with a success code is a genuinely hard failure to read.
 *
 * `/assets` is here for a sharper reason, found on the deployed site rather
 * than by reasoning about it. Vite emits content-hashed filenames, and during
 * a rolling deploy the load balancer has BOTH the old and the new task
 * registered. The browser fetches the new index.html, asks for the new hashed
 * stylesheet, and is routed to the old task, which does not have that file.
 * With `/assets` falling back, that request answered **200 with HTML labelled
 * `text/css`** — so the page rendered unstyled and nothing, anywhere, reported
 * an error. Roughly half of asset requests did this for the whole rollout.
 *
 * A 404 does not fix the race; only the rollout finishing does. But it turns a
 * silent wrong-content success into an honest failure that a reload clears,
 * and one that appears in logs instead of looking like a CSS bug.
 */
const NEVER_FALLBACK = ["/v1", "/health", "/ready", "/channels", "/assets"] as const;

export function isApiPath(path: string): boolean {
  return NEVER_FALLBACK.some((p) => path === p || path.startsWith(`${p}/`));
}

/**
 * Mount the built client, if it was built.
 *
 * Call AFTER `registerRoutes` and BEFORE `app.notFound`: the static handler
 * claims `/*`, so anything registered after it is unreachable.
 */
export function mountWebClient(app: Hono<AppEnv>, root: string): boolean {
  // `Bun.file(...).exists()` is async and this is a synchronous wiring step,
  // so the shell is probed through the filesystem instead.
  let present = false;
  try {
    present = statSync(`${root}/index.html`).isFile();
  } catch {
    present = false;
  }

  if (!present) {
    console.log(
      JSON.stringify({
        level: "info",
        message: "web client not mounted; no build at this path",
        root,
      }),
    );
    return false;
  }

  // Hashed asset filenames mean a stale cached bundle is a different URL, so
  // assets could be cached hard. Left to the defaults for now rather than
  // guessed at: index.html must NOT be cached hard, and getting that pair
  // wrong serves an old shell against new assets.
  app.use("/*", serveStatic({ root }));

  // Client-side routing: a deep link such as /c/<conversation-id> is a real
  // URL to the browser and nothing on disk. It has to return the shell with
  // status 200, or a refresh on any route but the root 404s.
  app.get("*", async (c, next) => {
    if (isApiPath(c.req.path)) return next();
    const index = Bun.file(`${root}/index.html`);
    if (!(await index.exists())) return next();
    return new Response(index, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  });

  console.log(JSON.stringify({ level: "info", message: "web client mounted", root }));
  return true;
}
