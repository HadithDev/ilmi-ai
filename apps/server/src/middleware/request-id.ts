/**
 * Request correlation.
 *
 * Attaches an id to every request and echoes it in the response. When someone
 * reports a wrong answer, this id is what connects their report to the log
 * line, the retrieved evidence and the traversal that produced it.
 */

import type { MiddlewareHandler } from "hono";

export const requestId: MiddlewareHandler<{ Variables: { requestId: string } }> = async (
  c,
  next,
) => {
  // Honour an id from upstream (the ALB or a calling service) so a single
  // trace survives across hops; generate one only when there isn't one.
  const incoming = c.req.header("x-request-id");
  const id = incoming ?? crypto.randomUUID();

  c.set("requestId", id);
  c.header("x-request-id", id);

  await next();
};
