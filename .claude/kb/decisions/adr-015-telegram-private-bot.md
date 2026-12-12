---
title: "ADR-015: The Telegram bot is private by allow-list, and answers out of band"
updated: 2026-12-12
status: accepted
---

# ADR-015 — Telegram is a private bot

## Context

The operator wants to ask Ilmi questions from Telegram. A Telegram bot is public by construction:
anyone can find it by name and message it, and every answer is a paid model call. Unlike Muslim
Tube ([[adr-013-external-channel-subjects]]), nothing upstream of Ilmi has signed anybody in — the
webhook secret proves Telegram sent a request, not who is typing.

Telegram also retries a webhook that has not answered, and an answer takes longer than it waits.

## Decision

1. **Allow-list of Telegram user ids** (`TELEGRAM_ALLOWED_USERS`). Empty means nobody. A refused
   user is told their numeric id and nothing else, which costs no tokens and is how the operator
   finds their own.
2. **Private chats only.** In a group the allow-list would admit a whole room on one member's id,
   and everyone would read everyone's questions.
3. **Subject `tg:<user id>`**, scoped by `ownedBy`, with the same daily token allowance as Muslim
   Tube ([[adr-014-token-allowance]]), sized by `TELEGRAM_DAILY_TOKENS`.
4. **Acknowledge, then answer.** The webhook returns 200 immediately and the answer goes out through
   `sendMessage` afterwards, with a per-task set of seen `update_id`s to drop the retries that
   still arrive.
5. **A webhook secret separate from the bot token** (`TELEGRAM_WEBHOOK_SECRET`). Telegram only
   accepts `[A-Za-z0-9_-]` there; the earlier skeleton compared against the bot token, which
   contains a colon, so no real request could ever have authenticated.

## Consequences

- **Given up: a public bot.** Opening it to everyone needs a sign-up story, abuse limits beyond a
  per-user allowance (a stranger can make new Telegram accounts), and a decision about who pays.
  None of that exists, so the default is closed. Revisit when the operator wants Telegram as a
  public product rather than a personal tool.
- **Given up: groups.** Revisit with a mention-only mode if anyone asks.
- **Given up: exactly-once delivery.** The seen-set is in memory and per task. During a rolling
  deploy a retry can land on the other task and be answered twice. Acceptable for a private bot;
  a shared table keyed by `update_id` is the fix if it ever matters.
- **Given up: a reply on a crash.** Work happens after the response, so a task killed mid-answer
  drops that question silently. The user asks again.
- No conversation history reaches the model yet (roadmap B3), so `/new` groups conversations for
  the record but does not change answers. The help text says so.
