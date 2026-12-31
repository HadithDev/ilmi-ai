/**
 * The daily token allowance.
 *
 * Counted in tokens rather than questions because a question is not a unit of
 * cost: "is coffee halal" and a three-paragraph situation with six narrations
 * retrieved differ by more than an order of magnitude, and an allowance in
 * questions charges them the same. Tokens are also the only figure the
 * provider actually bills, so the limit tracks the bill instead of
 * approximating it.
 *
 * The ledger is the `messages` table, not a counter. A counter is a second
 * source of truth that drifts from the thing it counts, needs its own reset
 * job, and cannot answer "why was today expensive". Summing is a cheap
 * indexed query at this scale, and it is correct across restarts, deploys and
 * however many tasks are running — none of which an in-process counter is.
 */

import { and, eq, gte, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { conversations, messages } from "../db/schema.ts";
import { IlmiError } from "../errors.ts";
import { ownedBy, type ConversationOwner } from "./ownership.ts";

/**
 * Refused because today's allowance is spent.
 *
 * Carries the numbers so a channel can render them, and `resetsAt` so the
 * answer to "when can I ask again" is a time rather than "tomorrow" — which
 * is wrong for anyone whose day does not start when UTC's does.
 */
export class DailyLimitError extends IlmiError {
  readonly code = "daily_token_limit";
  constructor(
    readonly limit: number,
    readonly used: number,
    readonly resetsAt: Date,
    /**
     * Whether a larger plan exists for this reader. False for a reader already
     * on the top plan, who would otherwise be told to buy what they have.
     */
    readonly upgradeable: boolean = true,
  ) {
    super(
      "You have used today's question allowance. It renews at " +
        `${resetsAt.toISOString()}.` +
        (upgradeable ? " To ask more before then, upgrade your plan." : ""),
    );
  }
}

/**
 * The start of the UTC day containing `now`.
 *
 * UTC rather than a local day, because the owner's timezone is not something
 * Ilmi knows: a channel vouches for a subject and nothing else. A fixed
 * boundary everyone can compute beats a local one that is wrong whenever the
 * guess is wrong, and it means two channels cannot disagree about whether an
 * answer fell on today.
 */
export function dayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export interface Allowance {
  limit: number;
  used: number;
  remaining: number;
  resetsAt: Date;
}

/** What this owner has spent since the start of the UTC day. */
export async function tokensUsedToday(
  db: Database,
  owner: ConversationOwner,
  now: Date = new Date(),
): Promise<number> {
  const [row] = await db
    .select({
      // COALESCE twice: once because SUM over no rows is null, and once per
      // column because a message written before token columns existed — or by
      // a provider that reported no usage — carries null rather than zero.
      total: sql<number>`coalesce(sum(
        coalesce(${messages.inputTokens}, 0) + coalesce(${messages.outputTokens}, 0)
      ), 0)::int`,
    })
    .from(messages)
    .innerJoin(conversations, eq(messages.conversationId, conversations.id))
    .where(and(ownedBy(owner), gte(messages.createdAt, dayStart(now))));

  return row?.total ?? 0;
}

/** Today's allowance for this owner, for a status endpoint. */
export async function allowanceFor(
  db: Database,
  owner: ConversationOwner,
  limit: number,
  now: Date = new Date(),
): Promise<Allowance> {
  const used = await tokensUsedToday(db, owner, now);
  const start = dayStart(now);
  return {
    limit,
    used,
    remaining: Math.max(0, limit - used),
    resetsAt: new Date(start.getTime() + 24 * 60 * 60 * 1000),
  };
}

/**
 * Refuse if the allowance is already spent.
 *
 * Checked before answering and charged after, which is the only order
 * available: what a question costs is not known until it has been answered.
 * The consequence is that the last question of the day can overshoot the
 * limit, by at most one answer. That is deliberate — the alternative is
 * estimating the cost in advance and refusing on a guess, which would
 * sometimes refuse a question that would have fitted.
 */
export async function assertWithinDailyTokens(
  db: Database,
  owner: ConversationOwner,
  limit: number,
  now: Date = new Date(),
  opts: { upgradeable?: boolean } = {},
): Promise<Allowance> {
  const allowance = await allowanceFor(db, owner, limit, now);
  if (allowance.remaining <= 0) {
    throw new DailyLimitError(
      allowance.limit,
      allowance.used,
      allowance.resetsAt,
      opts.upgradeable ?? true,
    );
  }
  return allowance;
}

/**
 * Refused because a whole channel has spent today's budget.
 *
 * The per-owner allowance does not bound a public channel: on Telegram anyone
 * can open another account in a minute, and each new account arrives with a
 * fresh allowance. This is the ceiling on the bill rather than on a person.
 * Its message says nothing about upgrading, because upgrading would not help.
 */
export class ChannelCeilingError extends IlmiError {
  readonly code = "channel_daily_ceiling";
  constructor(readonly resetsAt: Date) {
    super(
      "Ilmi has reached its daily limit for this channel. It renews at " +
        `${resetsAt.toISOString()}. Please try again then.`,
    );
  }
}

/** Tokens spent today by every conversation on one channel, whoever owns them. */
export async function channelTokensUsedToday(
  db: Database,
  channel: string,
  now: Date = new Date(),
): Promise<number> {
  const [row] = await db
    .select({
      total: sql<number>`coalesce(sum(
        coalesce(${messages.inputTokens}, 0) + coalesce(${messages.outputTokens}, 0)
      ), 0)::int`,
    })
    .from(messages)
    .innerJoin(conversations, eq(messages.conversationId, conversations.id))
    .where(and(eq(conversations.channel, channel), gte(messages.createdAt, dayStart(now))));
  return row?.total ?? 0;
}

/** Refuse if the channel as a whole has spent today's ceiling. Same check-then-charge order as above. */
export async function assertChannelWithinCeiling(
  db: Database,
  channel: string,
  ceiling: number,
  now: Date = new Date(),
): Promise<void> {
  if ((await channelTokensUsedToday(db, channel, now)) >= ceiling) {
    throw new ChannelCeilingError(new Date(dayStart(now).getTime() + 24 * 60 * 60 * 1000));
  }
}
