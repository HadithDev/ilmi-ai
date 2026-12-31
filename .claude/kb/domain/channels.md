---
title: Channels — how another product asks Ilmi a question
updated: 2026-12-31
---

# Channels

A channel is **not a service**. It is an inbound payload translated into an `AskRequest` and an
`AskResponse` rendered back into whatever the surface displays. All the reasoning is shared, and
forking retrieval per channel is how two versions of the truth get built by accident.

Adding one means a sibling file in `apps/server/src/channels/`, not a new deployable.

| Channel | Identity | Renders | Mounted at |
|---|---|---|---|
| web | Ilmi session cookie | Source cards in `apps/web` | `/v1/ask` |
| telegram | Webhook secret + Telegram user id → `tg:<id>` | Telegram HTML, in `telegram.ts` | `/channels/telegram/webhook` |
| muslimtube | Service key + `X-Ilmi-Subject` | **Nothing** — Muslim Tube renders | `/channels/muslimtube` |

## Muslim Tube

Muslim Tube's API calls this server to server. Its users are signed in on its side and Ilmi holds
no account for them — see [[adr-013-external-channel-subjects]].

```
browser ──▶ Muslim Tube API ──▶ Ilmi /channels/muslimtube/*
                                Authorization: Bearer <MUSLIMTUBE_CHANNEL_KEY>
                                X-Ilmi-Subject: mt:<their user id>
                                X-Ilmi-Plan: free | plus | unlimited
```

Both headers are required, and a request carrying the key with no subject is **refused**. It is not
"an anonymous Muslim Tube user"; it is a request that could read anybody's history.

`MUSLIMTUBE_CHANNEL_KEY` unset disables the channel outright — every route answers 401. That is the
default in a new environment, deliberately: treating "no key configured" as "no key required" turns
a forgotten secret into an open door.

`MUSLIMTUBE_DAILY_TOKENS` is the per-reader daily allowance: **100,000**. It opened at 60,000,
went to 400,000 on 2026-12-13 and was capped at 100,000 on 2026-12-17, both the operator's call —
a dozen answers a day stops a reader who is still working out what Ilmi is for, and 400,000 was
more than that takes. A product decision, not a measured ceiling — see
[[adr-014-token-allowance]]. The running service sets it explicitly, so the code default only
applies where the variable is absent.

**That number is the `free` plan.** Since 2026-12-31 Muslim Tube also sends `X-Ilmi-Plan`
([[adr-031-reader-plan-from-the-channel]]): `plus` reads `MUSLIMTUBE_PLUS_DAILY_TOKENS` (default
500,000 — Plus is $4.99 a month, operator's choice 2026-12-31), `unlimited` (Muslim Tube's admins) has no per-reader limit but is still
counted, and anything else — including no header — is `free`. `/status` answers with `plan`, and
`limit`/`remaining` are `null` for `unlimited`. A refusal says to upgrade only on `free`.

### The answer language

Muslim Tube sends **no** `language`. `AskRequest` fills it in from the question itself by counting
script — see [[adr-021-answer-language-from-the-question]] — so an Urdu question is answered in
Urdu without anyone touching a picker. Telegram still sends one, because `/lang` is a standing
preference a reader set on purpose.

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

The stream carries `step` events (the live work trail) and `GET /conversations/:id` returns each
message's stored `trail`; Muslim Tube's API passes both through untouched and its Ask screen renders
them, titles only: it leaves out the model id and the duration — see [[adr-020-live-work-trail]] and
[[adr-025-step-titles-for-readers]].

`/v1/library` is called directly and is public to everyone — see [[library]].

## Telegram

@IlmiAI_bot, public — see [[adr-015-telegram-public-bot]].

```
Telegram ──▶ Ilmi /channels/telegram/webhook        (200 at once)
             X-Telegram-Bot-Api-Secret-Token: <TELEGRAM_WEBHOOK_SECRET>
Ilmi ──▶ api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/sendMessage   (the answer, afterwards)
```

| Env | Meaning |
|---|---|
| `TELEGRAM_BOT_TOKEN` | From BotFather. Unset: the webhook answers 401 |
| `TELEGRAM_WEBHOOK_SECRET` | The `secret_token` passed to `setWebhook`; `[A-Za-z0-9_-]` only, validated at boot. Unset: 401 |
| `TELEGRAM_ACCESS` | `public` (anyone) or `allowlist` (default). Production: `public` |
| `TELEGRAM_ALLOWED_USERS` | Comma-separated user ids, read only when `allowlist`. Empty: nobody |
| `TELEGRAM_DAILY_TOKENS` | Per-user daily allowance, default 60,000 |
| `TELEGRAM_CHANNEL_DAILY_TOKENS` | All Telegram users together per UTC day, default 3,000,000 |

Private chats only. Commands: `/sources` (live per-book counts from `librarySummary`, never hardcoded), `/new`, `/lang en|ur|ar` (opens a new conversation in that language;
the choice lives on the conversation row), `/usage`, `/help`, and `/concise` / `/detailed`. Alone,
the depth command is remembered on the conversation (nullable `conversations.depth`, migration
0007); followed by a question it applies to that question only. The current conversation is the
subject's most recently updated one. Follow-ups work: the last turns are sent as context
([[retrieval]]).

Rendering is `parse_mode: HTML`. `& < >` are escaped first and the only tag produced is `<b>`
(from `**bold**` and headings). Long answers are split at paragraph boundaries **before**
conversion, with 3,500 characters of headroom under Telegram's 4,096 limit, because conversion
only adds length. A part Telegram refuses is resent as plain text rather than lost. Shape of a
reply: a first-line label ("Answered from N verified hadith", "General answer, not from Ilmi's
verified sources", "No verified source found"; none for `chat`), the answer, a "References" list
built from the citations (numbered to match `[n]`, no bare grade when `gradeAssessed` is false,
tafsir with edition, author and review state), and the not-a-fatwa disclaimer on everything except
`chat` replies. The typing indicator is refreshed every 4.5 seconds while the answer is produced.
A model-account 402 / out-of-credits error gets a clear "model account needs topping up" message
instead of a generic failure.

### Turning it on

**The deploy reads the live task definition, not `infra/ecs/ilmi-server.json`** (that file is the
template for creating the family). So the keys are added to the live `ilmi-server` definition —
console: new revision → container `server` — and the next deploy carries them forward:

- secrets `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` from `ilmi/backend/secrets` (they must
  exist in the secret first, or the task never starts — [[known-issues]])
- environment `TELEGRAM_ACCESS=public`

Then, once the new task is serving:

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

[[adr-013-external-channel-subjects]] · [[adr-014-token-allowance]] · [[adr-015-telegram-public-bot]] · [[guardrails]] · [[retrieval]]
