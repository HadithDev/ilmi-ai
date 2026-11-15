---
title: "ADR-004 — A Vite SPA for the app, a separate site for search"
updated: 2026-11-15
status: accepted
---

# ADR-004 — SPA for the app, separate site for search

## Context

Two conflicting needs. The chat app wants to feel instant and holds streaming state. The content —
answers worth finding, topic pages — wants to rank in search engines, which argues for SSR.

## Decision

**A Vite + TanStack SPA for the chat app, and a separate `website` app for public, indexable
content.** Next.js was considered and rejected; the user's call: *"vite tanstack spa is a better
option, faster."*

## What this gave up

- **Organic search on the chat app itself.** It will not rank. For a product meant to reach anyone
  anywhere, that is a real customer-acquisition cost.
- **One frontend.** Two apps, shared through `packages/ui`.
- **Server-side rendering of an answer.** A shared answer link renders client-side.

## Reversibility

Deliberately preserved. Apps hold no logic — they wire routes to `@ilmi/core` — so moving the
answer route behind a server-rendered shell is a wiring change, not a refactor. If organic search
turns out to matter more than it appears, this is cheap to revisit.

## Related
[[system-overview]]
