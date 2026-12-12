---
title: "ADR-015: The Telegram bot is public, bounded per user and per channel, and answers out of band"
updated: 2026-12-12
status: accepted
---

# ADR-015 — Telegram is a public bot with two budgets

## Context

The operator wants anyone to be able to find @IlmiAI_bot and ask it questions (decided 2026-12-12).
Every answer is a paid model call. Unlike Muslim Tube ([[adr-013-external-channel-subjects]]),
nothing upstream of Ilmi has signed anybody in: the webhook secret proves Telegram sent a request,
not who is typing, and a new Telegram account takes about a minute to make.

Telegram also retries a webhook that has not answered, and an answer takes longer than it waits.

## Decision

1. **`TELEGRAM_ACCESS=public` answers anyone in a private chat.** The default is `allowlist`
   (`TELEGRAM_ALLOWED_USERS`, empty means nobody), so an environment that has a token but no
   decision is not an open paid endpoint. Production sets `public` explicitly.
2. **Two budgets.** Each subject `tg:<user id>` gets the same daily token allowance as a Muslim Tube
   user ([[adr-014-token-allowance]], `TELEGRAM_DAILY_TOKENS`, default 60,000), with its upgrade
   message. On top of that a **channel ceiling** (`TELEGRAM_CHANNEL_DAILY_TOKENS`, default
   3,000,000) caps what all Telegram users together may spend per UTC day, because the per-user
   allowance does not bound anything when accounts are free. It sums the same `messages` ledger
   filtered by `conversations.channel`.
3. **Private chats only.** In a group, everyone reads everyone's questions, and the bot would be
   answering a room on one member's allowance.
4. **Acknowledge, then answer.** The webhook returns 200 immediately and the answer goes out through
   `sendMessage` afterwards, with a per-task set of seen `update_id`s to drop the retries that
   still arrive.
5. **A webhook secret separate from the bot token** (`TELEGRAM_WEBHOOK_SECRET`). Telegram only
   accepts `[A-Za-z0-9_-]` there; the earlier skeleton compared against the bot token, which
   contains a colon, so no real request could ever have authenticated.

## Consequences

- **Given up: a ceiling that is fair.** When the channel ceiling is hit, everyone on Telegram is
  refused until UTC midnight, including people who asked nothing that day. One person with many
  accounts can exhaust it. That is the price of bounding the bill without an identity; revisit with
  per-account age or rate signals if it starts happening.
- **Given up: a real upgrade.** The per-user refusal says "upgrade", and there is nothing to upgrade
  to yet — the same unkept promise as Muslim Tube's, tracked in [[decision-register]].
- **Given up: groups.** Revisit with a mention-only mode if anyone asks.
- **Given up: exactly-once delivery.** The seen-set is in memory and per task. During a rolling
  deploy a retry can land on the other task and be answered twice. A shared table keyed by
  `update_id` is the fix if it ever matters.
- **Given up: a reply on a crash.** Work happens after the response, so a task killed mid-answer
  drops that question silently. The user asks again.
- No conversation history reaches the model yet (roadmap B3), so `/new` groups conversations for
  the record but does not change answers. The help text says so.
