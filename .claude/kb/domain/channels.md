---
title: Channels — how another product asks Ilmi a question
updated: 2026-12-12
---

# Channels

A channel is **not a service**. It is an inbound payload translated into an `AskRequest` and an
`AskResponse` rendered back into whatever the surface displays. All the reasoning is shared, and
forking retrieval per channel is how two versions of the truth get built by accident.

Adding one means a sibling file in `apps/server/src/channels/`, not a new deployable.

| Channel | Identity | Renders | Mounted at |
|---|---|---|---|
| web | Ilmi session cookie | Source cards in `apps/web` | `/v1/ask` |
| telegram | Webhook secret + allow-listed user id → `tg:<id>` | Plain text, in `telegram.ts` | `/channels/telegram/webhook` |
| muslimtube | Service key + `X-Ilmi-Subject` | **Nothing** — Muslim Tube renders | `/channels/muslimtube` |

## Muslim Tube

Muslim Tube's API calls this server to server. Its users are signed in on its side and Ilmi holds
no account for them — see [[adr-013-external-channel-subjects]].

```
browser ──▶ Muslim Tube API ──▶ Ilmi /channels/muslimtube/*
                                Authorization: Bearer <MUSLIMTUBE_CHANNEL_KEY>
                                X-Ilmi-Subject: mt:<their user id>
```

Both headers are required, and a request carrying the key with no subject is **refused**. It is not
"an anonymous Muslim Tube user"; it is a request that could read anybody's history.

`MUSLIMTUBE_CHANNEL_KEY` unset disables the channel outright — every route answers 401. That is the
default in a new environment, deliberately: treating "no key configured" as "no key required" turns
a forgotten secret into an open door.

### This adapter renders nothing

Unlike Telegram, it returns the same `AskResponse` the web client reads. Muslim Tube has source
cards of its own and the honesty rules are enforced in its UI as well as here — a hadith whose
grade was never assessed never shows a grade, and tafsir always names its author.

### Routes

| | |
|---|---|
| `GET /status` | Allowance: `limit`, `used`, `remaining`, `resetsAt`, `upgradeHint` |
| `POST /ask` · `POST /ask/stream` | Allowance checked **before** the stream opens, so a refusal is an HTTP status rather than an SSE frame the composer is already reading |
| `GET`/`DELETE /conversations[/:id]` | Scoped by `ownedBy`, the same predicate the web routes use |
| `POST /feedback` | Targets the newest assistant message in an owned conversation |

`/v1/library` is called directly and is public to everyone — see [[library]].

## Telegram

A private bot for the operator — see [[adr-015-telegram-private-bot]].

```
Telegram ──▶ Ilmi /channels/telegram/webhook        (200 at once)
             X-Telegram-Bot-Api-Secret-Token: <TELEGRAM_WEBHOOK_SECRET>
Ilmi ──▶ api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/sendMessage   (the answer, afterwards)
```

| Env | Meaning |
|---|---|
| `TELEGRAM_BOT_TOKEN` | From BotFather. Unset: the webhook answers 401 |
| `TELEGRAM_WEBHOOK_SECRET` | The `secret_token` passed to `setWebhook`; `[A-Za-z0-9_-]` only, validated at boot. Unset: 401 |
| `TELEGRAM_ALLOWED_USERS` | Comma-separated Telegram user ids. Empty: nobody is answered |
| `TELEGRAM_DAILY_TOKENS` | Per-user daily allowance, default 60,000 |

Private chats only. A stranger is told their numeric id and nothing else. Commands: `/new`,
`/lang en|ur|ar` (opens a new conversation in that language; the choice lives on the conversation
row), `/usage`, `/help`. The current conversation is the subject's most recently updated one.

Rendering is plain text, never `parse_mode`: sources numbered to match the `[n]` markers, no bare
grade when `gradeAssessed` is false, tafsir with edition, author and review state, the not-a-fatwa
line always. Long answers split at paragraph boundaries under Telegram's 4,096 limit.

### Turning it on

Not wired into `infra/ecs/ilmi-server.json` yet, because a secret declared there must already exist
in `ilmi/backend/secrets` or the task never starts ([[known-issues]]). In order: add
`TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` to the secret (read, merge, write), then declare
them in the task definition with `TELEGRAM_ALLOWED_USERS` as a plain environment value, deploy, then:

```bash
curl -s "https://api.telegram.org/bot$TOKEN/setWebhook" \
  -d url=https://ilmi.hadithtranslation.com/channels/telegram/webhook \
  -d secret_token="$SECRET" -d 'allowed_updates=["message"]'
```

## The rule that makes isolation structural

Every conversation query takes a `ConversationOwner` and builds its predicate with `ownedBy`. There
is no overload that takes a bare id.

This is not style. `resolveConversation` once documented "ownership is part of the lookup" and
matched on the conversation id alone, so a stranger's question could be appended to your thread —
and because the history route *did* scope correctly, appending made them a participant and handed
them the whole conversation. A rule written in a comment is a rule that gets skipped; a rule in a
parameter type cannot be.

## Related

[[adr-013-external-channel-subjects]] · [[adr-014-token-allowance]] · [[adr-015-telegram-private-bot]] · [[guardrails]] · [[retrieval]]
