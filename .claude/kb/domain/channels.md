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
| telegram | Webhook secret; no stored identity at all | Compact text, in `telegram.ts` | `/channels/telegram` |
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

## The rule that makes isolation structural

Every conversation query takes a `ConversationOwner` and builds its predicate with `ownedBy`. There
is no overload that takes a bare id.

This is not style. `resolveConversation` once documented "ownership is part of the lookup" and
matched on the conversation id alone, so a stranger's question could be appended to your thread —
and because the history route *did* scope correctly, appending made them a participant and handed
them the whole conversation. A rule written in a comment is a rule that gets skipped; a rule in a
parameter type cannot be.

## Related

[[adr-013-external-channel-subjects]] · [[adr-014-token-allowance]] · [[guardrails]] · [[retrieval]]
