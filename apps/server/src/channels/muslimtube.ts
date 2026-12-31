/**
 * Muslim Tube channel adapter.
 *
 * Muslim Tube's API calls this server to server, with its own users signed in
 * on its own side. Ilmi has no account for those people and must not grow one:
 * what arrives is a subject that Muslim Tube vouches for, namespaced to its
 * channel, and that subject is all the identity any of these routes has.
 *
 * Unlike Telegram, this channel renders nothing. Muslim Tube has source cards
 * of its own, so the adapter's job is authentication, scoping and the daily
 * allowance — the payloads are the same `AskResponse` the web client reads.
 * Rendering per channel is how two versions of the truth get built by
 * accident; this one deliberately has no render step at all.
 */

import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { and, asc, desc, eq } from "drizzle-orm";
import { AskRequest } from "@ilmi/contracts";
import {
  NotFoundError,
  ValidationError,
  allowanceFor,
  assertWithinDailyTokens,
  dayStart,
  ownedBy,
  tokensUsedToday,
  schema,
  type ConversationOwner,
} from "@ilmi/core";
import { persist, resolveConversation } from "../routes/ask.ts";
import type { AppEnv } from "../app.ts";

export const muslimtube = new Hono<AppEnv>();

/** The channel name written on every conversation this adapter opens. */
const CHANNEL = "muslimtube";

/**
 * Namespace for subjects from this channel.
 *
 * Not decoration: two channels' user id spaces can collide, and a bare id
 * would let a Telegram chat id inherit a Muslim Tube user's history — or the
 * reverse — the first time both are numeric.
 */
const SUBJECT_PREFIX = "mt:";

/**
 * Authenticate the caller, and establish whose conversation this is.
 *
 * Two separate facts, deliberately checked together because neither is any
 * use alone. The bearer token says Muslim Tube is calling; the subject header
 * says which of its users it is calling for. A request with the key and no
 * subject is not "an anonymous Muslim Tube user" — it is a request that could
 * read anybody's history, so it is refused.
 *
 * Returns null when the caller is not Muslim Tube, so the route can answer
 * 401 without this function knowing what an HTTP status is.
 */
export function authenticate(
  authorization: string | undefined,
  subjectHeader: string | undefined,
  expectedKey: string | undefined,
): ConversationOwner | null {
  // An unset key disables the channel outright. The alternative — treating
  // "no key configured" as "no key required" — turns a missing secret in a
  // new environment into an open door, which is the most expensive possible
  // default.
  if (!expectedKey) return null;

  const presented = authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : undefined;
  if (!presented || !timingSafeEqual(presented, expectedKey)) return null;

  const subject = subjectHeader?.trim();
  if (!subject || !subject.startsWith(SUBJECT_PREFIX)) return null;
  // The prefix alone is not a subject. `mt:` with nothing after it would be a
  // single shared owner that every Muslim Tube user could read.
  if (subject.length <= SUBJECT_PREFIX.length) return null;

  return { kind: "external", subject };
}

/**
 * Constant-time comparison.
 *
 * `===` on a secret leaks its length and prefix through timing. The cost of
 * doing it properly is three lines, so there is no reason to accept the leak
 * even though exploiting it over a network is hard.
 */
function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  // Lengths differing is itself a mismatch, and comparing different lengths
  // byte-by-byte would read out of bounds — so fold the length in rather than
  // returning early on it.
  let mismatch = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    mismatch |= (left[i] ?? 0) ^ (right[i % right.length] ?? 0);
  }
  return mismatch === 0;
}

/**
 * Guard every route in this adapter.
 *
 * Applied as middleware rather than per handler, so a route added later is
 * protected by default. Forgetting to add a guard is a far easier mistake than
 * forgetting to remove one.
 */
muslimtube.use("*", async (c, next) => {
  const { env } = c.get("container");
  const owner = authenticate(
    c.req.header("authorization"),
    c.req.header("x-ilmi-subject"),
    env.MUSLIMTUBE_CHANNEL_KEY,
  );
  if (!owner) {
    return c.json({ error: { code: "unauthenticated", message: "Not authorised" } }, 401);
  }
  c.set("channelOwner", owner);
  await next();
});

/**
 * The plans Muslim Tube may assign a reader. See ADR-031.
 *
 * Ilmi does not know who Muslim Tube's admins or subscribers are and must not
 * learn: it holds no account for these people. Muslim Tube already vouches for
 * *who* is asking with the subject header, under the channel key; the plan is
 * the same kind of claim, made by the same authenticated caller, about the
 * same person. A caller able to forge the plan could already forge the
 * subject, so the header widens nothing that the key did not already grant.
 */
export type MuslimTubePlan = "free" | "plus" | "unlimited";

/**
 * Read `X-Ilmi-Plan`, failing closed.
 *
 * Exact-string match, and anything else — absent, empty, a typo, a different
 * case — is `free`. A Muslim Tube deploy that predates the header, or one
 * that sends it wrong, must cost the reader their bigger allowance rather
 * than hand every reader an unlimited one.
 */
export function parsePlan(header: string | undefined): MuslimTubePlan {
  if (header === "plus") return "plus";
  if (header === "unlimited") return "unlimited";
  return "free";
}

/** The daily token limit for a plan; null means no per-reader limit. */
export function limitForPlan(
  plan: MuslimTubePlan,
  env: { MUSLIMTUBE_DAILY_TOKENS: number; MUSLIMTUBE_PLUS_DAILY_TOKENS: number },
): number | null {
  if (plan === "unlimited") return null;
  if (plan === "plus") return env.MUSLIMTUBE_PLUS_DAILY_TOKENS;
  return env.MUSLIMTUBE_DAILY_TOKENS;
}

/**
 * Refuse if this reader's plan has spent today's allowance.
 *
 * An unlimited reader is never refused, but their answers are still written
 * to `messages` with their token counts by `persist` — the ledger is the
 * messages table, so what an admin spends stays visible to the same query
 * that bills everyone else. Only a free reader is told an upgrade exists:
 * there is nothing above `plus` to buy.
 */
async function assertPlanAllows(
  db: Parameters<typeof assertWithinDailyTokens>[0],
  me: ConversationOwner,
  plan: MuslimTubePlan,
  env: { MUSLIMTUBE_DAILY_TOKENS: number; MUSLIMTUBE_PLUS_DAILY_TOKENS: number },
): Promise<void> {
  const limit = limitForPlan(plan, env);
  if (limit === null) return;
  await assertWithinDailyTokens(db, me, limit, new Date(), { upgradeable: plan === "free" });
}

function plan(c: { req: { header: (name: string) => string | undefined } }): MuslimTubePlan {
  return parsePlan(c.req.header("x-ilmi-plan"));
}

function owner(c: { get: (k: "channelOwner") => ConversationOwner | null }): ConversationOwner {
  const value = c.get("channelOwner");
  if (!value) throw new Error("channel route reached without an owner");
  return value;
}

async function parseAsk(body: unknown) {
  const parsed = AskRequest.safeParse(body);
  if (!parsed.success) {
    throw new ValidationError("Invalid ask request", parsed.error.flatten());
  }
  return parsed.data;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Asking
 * ────────────────────────────────────────────────────────────────────────── */

/** What this subject may still spend today, for the composer to show. */
muslimtube.get("/status", async (c) => {
  const { db, env } = c.get("container");
  const me = owner(c);
  const readerPlan = plan(c);
  const limit = limitForPlan(readerPlan, env);

  if (limit === null) {
    // No limit, but still the real figure spent: an admin watching their own
    // usage is how an expensive question gets noticed before the bill does.
    const now = new Date();
    return c.json({
      plan: readerPlan,
      limit: null,
      used: await tokensUsedToday(db, me, now),
      remaining: null,
      resetsAt: new Date(dayStart(now).getTime() + 24 * 60 * 60 * 1000).toISOString(),
      upgradeHint: null,
    });
  }

  const allowance = await allowanceFor(db, me, limit);
  return c.json({
    plan: readerPlan,
    ...allowance,
    resetsAt: allowance.resetsAt.toISOString(),
    // Stated by the side that owns the limit, so the channel does not have to
    // invent wording for a refusal it did not decide on. Only a free reader
    // has something to upgrade to.
    upgradeHint:
      allowance.remaining > 0 || readerPlan !== "free"
        ? null
        : "You have used today's allowance. Upgrade for a larger daily limit.",
  });
});

muslimtube.post("/ask", async (c) => {
  const request = await parseAsk(await c.req.json());
  const { agent, db, env } = c.get("container");
  const me = owner(c);

  await assertPlanAllows(db, me, plan(c), env);

  const conversationId = await resolveConversation(db, me, request, CHANNEL);
  const response = await agent.answer(request, conversationId);
  await persist(db, conversationId, request.question, response);

  return c.json(response);
});

muslimtube.post("/ask/stream", async (c) => {
  const request = await parseAsk(await c.req.json());
  const { agent, db, env } = c.get("container");
  const me = owner(c);

  // Before the stream opens, so a refusal is an HTTP status the channel can
  // turn into a form error. Once SSE has begun the only way to report is
  // in-band, where Muslim Tube's composer is already reading deltas.
  await assertPlanAllows(db, me, plan(c), env);

  const conversationId = await resolveConversation(db, me, request, CHANNEL);

  return streamSSE(c, async (stream) => {
    try {
      for await (const event of agent.answerStream(request, conversationId)) {
        await stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
        if (event.type === "done") {
          await persist(db, conversationId, request.question, event.response);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Stream failed";
      await stream.writeSSE({
        event: "error",
        data: JSON.stringify({ type: "error", message }),
      });
    }
  });
});

/* ────────────────────────────────────────────────────────────────────────────
 * History
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * This subject's conversations.
 *
 * Same shape as `/v1/conversations`, so Muslim Tube's history panel and the
 * web client read the same payload. The scoping is `ownedBy`, which is the
 * same predicate the web routes use — one rule, applied in both places, rather
 * than two that have to be kept in agreement.
 */
muslimtube.get("/conversations", async (c) => {
  const { db } = c.get("container");

  const rows = await db
    .select({
      id: schema.conversations.id,
      language: schema.conversations.language,
      createdAt: schema.conversations.createdAt,
      updatedAt: schema.conversations.updatedAt,
    })
    .from(schema.conversations)
    .where(ownedBy(owner(c)))
    .orderBy(desc(schema.conversations.updatedAt))
    .limit(50);

  const withTitles = await Promise.all(
    rows.map(async (row) => {
      const [first] = await db
        .select({ content: schema.messages.content })
        .from(schema.messages)
        .where(and(eq(schema.messages.conversationId, row.id), eq(schema.messages.role, "user")))
        .orderBy(asc(schema.messages.createdAt))
        .limit(1);
      return { ...row, title: first?.content ?? "Untitled" };
    }),
  );

  return c.json({ conversations: withTitles });
});

muslimtube.get("/conversations/:id", async (c) => {
  const { db } = c.get("container");

  const [conversation] = await db
    .select()
    .from(schema.conversations)
    .where(and(eq(schema.conversations.id, c.req.param("id")), ownedBy(owner(c))))
    .limit(1);

  // Someone else's conversation and one that does not exist answer
  // identically. Anything else is an oracle for which ids are real.
  if (!conversation) throw new NotFoundError("Conversation not found");

  const messages = await db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.conversationId, conversation.id))
    .orderBy(asc(schema.messages.createdAt));

  return c.json({ conversation, messages });
});

muslimtube.delete("/conversations/:id", async (c) => {
  const { db } = c.get("container");

  await db
    .delete(schema.conversations)
    .where(and(eq(schema.conversations.id, c.req.param("id")), ownedBy(owner(c))));

  return c.json({ ok: true });
});

/* ────────────────────────────────────────────────────────────────────────────
 * Feedback
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * What a reader thought of an answer.
 *
 * The most valuable signal this system collects: in a grounded system the
 * failure that matters is a confident, well-cited, wrong answer, which looks
 * exactly like a right one from the outside.
 *
 * `feedback.message_id` is NOT NULL, and a reader who has just watched an
 * answer stream in does not have a message id — the row was written on the
 * terminal event, after the UI had already rendered it. So the target is
 * resolved here: the newest assistant message in the conversation, which is
 * the answer they are looking at. An explicit `messageId` is honoured when
 * given, and verified to belong to the same conversation.
 *
 * Scoped like everything else. Without the ownership check this is a way to
 * write rows against a stranger's thread.
 */
muslimtube.post("/feedback", async (c) => {
  const { db } = c.get("container");
  const body = (await c.req.json()) as {
    conversationId?: string;
    messageId?: string;
    verdict?: string;
    note?: string;
  };

  const verdict = body.verdict;
  if (verdict !== "helpful" && verdict !== "wrong" && verdict !== "unclear") {
    throw new ValidationError("verdict must be helpful, wrong or unclear");
  }
  if (!body.conversationId) throw new ValidationError("conversationId is required");

  const [conversation] = await db
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(and(eq(schema.conversations.id, body.conversationId), ownedBy(owner(c))))
    .limit(1);
  if (!conversation) throw new NotFoundError("Conversation not found");

  const [target] = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.conversationId, conversation.id),
        eq(schema.messages.role, "assistant"),
        ...(body.messageId ? [eq(schema.messages.id, body.messageId)] : []),
      ),
    )
    .orderBy(desc(schema.messages.createdAt))
    .limit(1);

  // A messageId that is real but belongs to another conversation lands here
  // too, because the ownership filter is part of the same query.
  if (!target) throw new NotFoundError("No answer to leave feedback on");

  await db.insert(schema.feedback).values({
    messageId: target.id,
    // The three verdicts join the existing vocabulary rather than being
    // mapped onto it: `wrong` is not the same claim as `inaccurate`, which a
    // reviewer records after reading the sources, and flattening them would
    // lose which of the two a row came from.
    kind: verdict,
    comment: body.note ?? null,
  });

  return c.json({ ok: true });
});
