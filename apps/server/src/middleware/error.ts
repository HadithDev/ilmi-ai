/**
 * Error handling — the only place domain errors become HTTP.
 *
 * Core throws typed errors that know nothing about HTTP; this maps them to
 * status codes. Because the mapping lives here, route handlers contain no
 * try/catch and no status-code decisions, which is what keeps them thin.
 */

import type { ErrorHandler } from "hono";
import {
  ChannelCeilingError,
  DailyLimitError,
  IlmiError,
  NotFoundError,
  UpstreamError,
  ValidationError,
} from "@ilmi/core";

/** Maps a domain error to its HTTP status. Anything unrecognised is a 500. */
function statusFor(error: unknown): number {
  if (error instanceof ValidationError) return 400;
  if (error instanceof NotFoundError) return 404;
  // 429 rather than 403: the caller is entitled to ask, just not again today,
  // and the difference tells a client whether to show an upgrade prompt or a
  // permissions error.
  if (error instanceof DailyLimitError) return 429;
  if (error instanceof ChannelCeilingError) return 429;
  // A dependency failing is not the client's fault, and is worth retrying.
  if (error instanceof UpstreamError) return 502;
  if (error instanceof IlmiError && error.code === "not_implemented") return 501;
  return 500;
}

export const errorHandler: ErrorHandler = (error, c) => {
  const status = statusFor(error);
  const requestId = c.get("requestId");

  // Log the full error server-side; return only what is safe to expose.
  // An internal failure's message can carry connection strings or query
  // fragments, so 5xx responses get a generic body and the request id.
  console.error(
    JSON.stringify({
      level: "error",
      requestId,
      path: c.req.path,
      status,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    }),
  );

  // Expose the message for our own error types and hide it for everything
  // else. The distinction is authorship, not status code: we wrote every
  // `IlmiError` message and know none of them leak internals, whereas an
  // unexpected throw can carry a connection string or a query fragment.
  const isOurs = error instanceof IlmiError;
  const body = {
    error: {
      code: isOurs ? error.code : "internal_error",
      message: isOurs ? error.message : "Internal server error",
      requestId,
      // A refusal the user can act on carries the numbers behind it. Without
      // them the channel has to guess what to say, and a guess about somebody
      // else's allowance is how a wrong figure ends up on a screen.
      ...(error instanceof DailyLimitError
        ? {
            limit: error.limit,
            used: error.used,
            resetsAt: error.resetsAt.toISOString(),
            upgradeable: error.upgradeable,
          }
        : {}),
    },
  };

  return c.json(body, status as 400);
};
