/**
 * The ask endpoint — the one route that matters.
 *
 * Note how little happens here. The handler validates input, calls the agent,
 * and shapes the reply. Every decision about *how* to answer lives in
 * `@ilmi/core`, which is what lets the eval harness measure answer quality
 * without starting a web server.
 */

import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { AskRequest } from "@ilmi/contracts";
import { ValidationError } from "@ilmi/core";
import type { AppEnv } from "../app.ts";

export const ask = new Hono<AppEnv>();

/** Parse and validate a request body, or throw a domain error the error
 *  middleware knows how to turn into a 400. */
async function parseAskRequest(body: unknown) {
  const parsed = AskRequest.safeParse(body);
  if (!parsed.success) {
    throw new ValidationError("Invalid ask request", parsed.error.flatten());
  }
  return parsed.data;
}

/**
 * POST /ask — answer in one response.
 *
 * Used by channels that cannot stream: Telegram, WhatsApp, external API
 * consumers. Slower to first byte, simpler to consume.
 */
ask.post("/ask", async (c) => {
  const request = await parseAskRequest(await c.req.json());
  const { agent } = c.get("container");

  const conversationId = request.conversationId ?? crypto.randomUUID();
  const response = await agent.answer(request, conversationId);

  return c.json(response);
});

/**
 * POST /ask/stream — answer incrementally over SSE.
 *
 * The web client uses this. Citations arrive before the prose that depends on
 * them, so source cards render while the answer is still being written —
 * which also means a reader sees what the answer is grounded in before they
 * read the answer itself.
 */
ask.post("/ask/stream", async (c) => {
  const request = await parseAskRequest(await c.req.json());
  const { agent } = c.get("container");

  const conversationId = request.conversationId ?? crypto.randomUUID();

  return streamSSE(c, async (stream) => {
    try {
      for await (const event of agent.answerStream(request, conversationId)) {
        await stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
      }
    } catch (error) {
      // The response has already begun, so the error middleware cannot set a
      // status. Report the failure in-band and let the client render it —
      // otherwise a mid-stream failure looks like an answer that stopped for
      // no reason.
      const message = error instanceof Error ? error.message : "Stream failed";
      await stream.writeSSE({
        event: "error",
        data: JSON.stringify({ type: "error", message }),
      });
    }
  });
});
