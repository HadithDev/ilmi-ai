---
title: "ADR-031: The channel names the reader's plan; Ilmi maps it to a daily limit"
updated: 2026-12-31
status: accepted
---

# ADR-031 — The channel names the reader's plan

Decided 2026-12-31. Extends [[adr-014-token-allowance]]; does not replace it.

## Context

The operator asked for two things on the same day: Muslim Tube **admins get unlimited Ilmi
tokens**, and a paid **Muslim Tube Plus** gets a larger allowance. Both are per-reader limits, and
[[adr-014-token-allowance]] gave every Muslim Tube reader the one number in
`MUSLIMTUBE_DAILY_TOKENS`.

Ilmi cannot tell an admin or a subscriber apart. By [[adr-013-external-channel-subjects]] it holds
an opaque subject (`mt:<id>`) and no directory of Muslim Tube's users, roles or payments. Whoever
decides the plan has to be the side that knows those facts.

## Decision

Muslim Tube's server sends **`X-Ilmi-Plan: free | plus | unlimited`** on every channel call, next to
`X-Ilmi-Subject`, under the same channel key. Ilmi maps it:

| plan | daily tokens |
|---|---|
| `free` | `MUSLIMTUBE_DAILY_TOKENS` |
| `plus` | `MUSLIMTUBE_PLUS_DAILY_TOKENS` (default 500,000, set 2026-12-31 when Plus was priced at $4.99 a month) |
| `unlimited` | no per-reader limit |

- **Fails closed.** Absent, empty, a different case or a typo all read as `free`. A Muslim Tube
  deploy that predates the header costs its readers their bigger allowance; it never hands
  everyone an unlimited one.
- **Unlimited is still counted.** Answers are persisted with their tokens like anyone's, and
  `/status` returns the real `used` with `limit: null`. The messages table stays the one ledger.
- **Only a free reader is told to upgrade.** A refusal for `plus` carries `upgradeable: false` and
  no upgrade line, since there is nothing higher to buy.
- Muslim Tube decides the plan in one place, `IlmiService.planFor`. Who counts as an admin is
  recorded in Muslim Tube's own vault, not here.

## Consequences

- **Gave up: Ilmi as the authority on who may spend what.** A Muslim Tube bug or a leaked channel
  key can claim `unlimited` for anyone. This is no wider than what the key already granted — a
  holder can already name any subject and so read anyone's history — but it now also reaches the
  bill. There is no channel-wide ceiling on Muslim Tube as there is on Telegram
  ([[adr-015-telegram-public-bot]]); add one if unlimited spend ever shows up uninvited.
- **Gave up: a plan Ilmi could verify.** A signed claim (JWT from Muslim Tube with the plan in it)
  was the alternative. It buys nothing while the same key authenticates the subject, and adds a
  second secret to rotate.
- Plans are per channel. Telegram has no plans and keeps `TELEGRAM_DAILY_TOKENS`.

Revisit if a channel other than Muslim Tube needs plans, or if Ilmi ever holds its own accounts.
