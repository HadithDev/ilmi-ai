---
title: "ADR-013: Channels own their users; Ilmi stores an opaque subject"
updated: 2026-12-12
status: accepted
---

# ADR-013 — External channel subjects

## Context

Muslim Tube is adding an Ask Ilmi screen. Its users are signed in on its side, it has hundreds of
thousands of accounts, and nobody wants a second sign-in in the middle of a question.

Three ways to give those people a conversation history that is theirs:

1. **Mirror the accounts.** Ilmi creates a user row per Muslim Tube user, keyed by their id.
2. **Federate.** Muslim Tube issues a token Ilmi verifies — OIDC, or a signed JWT.
3. **Opaque subject.** Muslim Tube calls server to server with a service credential and says which
   of its users it is calling for. Ilmi stores that string and scopes by it.

Option 1 means Ilmi holds an account directory for a product it is not part of, which has to be
kept in step: a deleted Muslim Tube user leaves a live Ilmi user, and the two id spaces are now a
migration apart forever. It also quietly makes Ilmi responsible for personal data it has no reason
to hold.

Option 2 is the right answer at a scale neither product is at. It needs key distribution, rotation,
clock-skew handling and a verification path on every request, and it buys protection against a
threat — Muslim Tube's own API lying about which of its users is asking — that is not meaningfully
different from Muslim Tube's API lying in any other way. It holds the service credential either
way.

What forced the decision now rather than later is a bug found while planning this: `resolveConversation`
in the ask route documented "ownership is part of the lookup" and matched on the conversation id
alone. The history route scoped correctly, so appending to a stranger's conversation also made you
a participant in it and handed you the whole thread. Whatever identity model is chosen, the fix is
the same shape — ownership has to be a value that every conversation query is forced to take — and
it is cheaper to introduce that once, with the second kind of owner already in it.

## Decision

**A conversation is owned by an Ilmi user or by a channel subject, never both.**
`conversations.external_subject` is a nullable text column, namespaced per channel (`mt:<userId>`),
with no foreign key to anything.

**`ConversationOwner` is the only way to scope a conversation query.** `ownedBy(owner)` builds the
predicate; `ownerColumns(owner)` builds the insert. A user owner additionally requires
`external_subject IS NULL` and a channel owner requires `user_id IS NULL`, so a row that somehow
carried both matches neither rather than both.

**The channel authenticates with a shared secret and asserts the subject.** `MUSLIMTUBE_CHANNEL_KEY`
in the `Authorization` header, `X-Ilmi-Subject: mt:<id>`. An unset key disables the channel
entirely.

**Ilmi stores no account for these people** — no email, no name, no profile. The subject is opaque
here and meaningless outside Muslim Tube.

## Consequences

What this gives up:

- **Ilmi cannot tell you who asked.** A support request about a specific conversation can only be
  resolved with Muslim Tube's help, because `mt:8f21…` resolves to a person only there. This is the
  intended trade, but it will be inconvenient the first time it matters.
- **Muslim Tube's API is trusted to say who it is calling for.** A bug there — or a compromise —
  can read any Muslim Tube user's Ilmi history. Federation would not fully remove this, since the
  same service holds the credential, but it would narrow it to the token-minting path rather than
  every call site.
- **No cross-channel identity.** Someone who uses Muslim Tube and signs in to Ilmi directly has two
  separate histories, and there is deliberately no way to join them. Joining them would mean
  knowing they are the same person, which is exactly what this decision declines to know.
- **The namespace is load-bearing and unenforced.** `mt:` is checked in the adapter, not by a
  constraint. A second channel that forgot to namespace would collide, and nothing in the database
  would stop it.

What would have to be true to revisit it: a third or fourth channel, or a partner who will not hold
a long-lived shared secret. At that point the key distribution cost of federation is being paid
anyway, and option 2 becomes the cheaper one.

## Related

[[adr-001-read-only-consumer]] · [[system-overview]] · [[roadmap]]
