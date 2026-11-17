/**
 * Which paths the SPA fallback must not answer for.
 *
 * The failure this guards is quiet: an unmatched path under an API prefix
 * handed `index.html` with status 200. A client expecting JSON then parses
 * HTML and reports a syntax error, which points at the response body rather
 * than at the routing — so it gets read as a serialisation bug for a while
 * before anyone checks the status code was 200 on a path that does not exist.
 */

import { describe, expect, it } from "bun:test";
import { isApiPath } from "./web.ts";

describe("isApiPath", () => {
  it("claims every API prefix and what hangs below it", () => {
    for (const path of [
      "/v1",
      "/v1/ask",
      "/v1/ask/stream",
      "/v1/conversations/abc",
      "/v1/bogus", // the point: unmatched, but still the API's 404 to give
      "/health",
      "/ready",
      "/channels/telegram",
      "/channels/telegram/webhook",
    ]) {
      expect(isApiPath(path)).toBe(true);
    }
  });

  it("never hands a hashed asset to the shell", () => {
    // The deploy-window bug: during a rolling deploy the load balancer has
    // both tasks registered, the browser asks the OLD one for the NEW
    // stylesheet, and a fallback answered 200 with HTML labelled text/css —
    // so the page rendered unstyled and nothing reported an error.
    for (const path of [
      "/assets/index-D1_A0hDc.js",
      "/assets/index-vghRECAh.css",
      "/assets/anything.woff2",
    ]) {
      expect(isApiPath(path)).toBe(true);
    }
  });

  it("leaves client routes to the shell", () => {
    for (const path of ["/", "/ask", "/c/abc", "/settings", "/about"]) {
      expect(isApiPath(path)).toBe(false);
    }
  });

  it("does not match on a shared prefix that is not a path segment", () => {
    // `/healthcheck` and `/v1x` are not under `/health` or `/v1`. Matching
    // them would hand the API's 404 to a client route — the mirror image of
    // the bug above, and just as confusing.
    for (const path of ["/healthcheck", "/readyz", "/v1x", "/channelsx"]) {
      expect(isApiPath(path)).toBe(false);
    }
  });
});
