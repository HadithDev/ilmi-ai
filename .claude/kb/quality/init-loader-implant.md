---
title: The init-loader implant (December 2026)
updated: 2026-12-12
---

# The init-loader implant

A credential-stealing loader was planted in every project repository, removed once on
2026-11-22, and came back. Measured 2026-12-10 by scanning every blob of every branch, tag and
pull-request ref of all five HadithDev repositories.

## What it looked like

All five shapes are checked by `.github/implant-guard.py`, which every deploy now waits on.

| Shape | Where it was found |
|---|---|
| A file named `init`: ~30 harmless-looking lines, then one 31,000-character line of obfuscated JavaScript pushed off-screen by spaces | repo root, `clientapp/`, `server/`, `apps/*/`, `eval/` |
| `node init && ` prefixed on `dev`, `start` and `build` scripts in `package.json` | everywhere there was an `init` |
| The same payload appended after a long run of spaces to the last line of a real file | `app.js`, `babel.config.js`, `vite.config.mjs`, `server/.eslintrc.js`, `scripts/create-account.ts` |
| JavaScript disguised as a font | `public/fonts/fa-solid-700.otf`/`.ttf`, `…/__tests__/public/fonts/fa-brand-400.orc` |
| `.vscode/tasks.json` that runs that "font" on **folder open**, with `.vscode/settings.json` switching automatic tasks on | hadith-data-respository, islam_info_tube |

The payload resolves its command-and-control address through an Ethereum contract read via
public Ethereum API providers, so blocking one domain does not stop it.

## How it spread and came back

- **Opening a repository in VS Code ran it**, through the folder-open task. That is the likely
  way developer machines were infected; nobody had to run a script.
- An infected machine **amends the latest commit and force-pushes**. That is why the history shows
  the `init` file *added* by many authors (2025-10 onward) and never deleted, and why commits
  whose message says "cleanup" or "review fixes" carry it. A removal is undone the next time an
  infected machine pushes.
- CI built and deployed images whose build scripts ran it, so treat every secret a runner or a
  container could read as exposed.

## What was done (2026-12-10)

- History of every branch rewritten with `git filter-repo`: loader files and fake fonts dropped,
  appended payloads stripped, `node init &&` removed. Every commit hash from the first infected
  commit onward changed. **Old clones must be deleted and re-cloned, never pulled or merged** — a
  merge brings the implant straight back.
- `implant-guard` on every push and pull request; deploy jobs `need` it. Since 2026-12-12 it is a
  job of `security.yml` beside the supply-chain and secret scans — see [[ci-security-gates]].

## Still open

- 🔴 **Credentials.** Rotate GitHub tokens/SSH keys, AWS keys, database passwords and API keys
  (OpenRouter, OpenAI, Speechify) that any developer machine, runner or container held.
- 🔴 **Infected machines.** Any machine that opened these repos in VS Code or ran a script since
  2025-10 should be treated as compromised before it pushes again.
- 🟠 **`refs/pull/*` on GitHub cannot be rewritten by us.** Old pull-request refs keep the
  infected commits reachable on github.com until GitHub Support purges them.
- 🟠 **Force-push protection.** Without "block force pushes" on `main`, an infected machine can
  silently replace the history again; the guard then fails the deploy but the code is on `main`.
