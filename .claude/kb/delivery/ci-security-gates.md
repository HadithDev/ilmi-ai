---
title: CI security gates
updated: 2026-12-12
---

# CI security gates

How a commit reaches ECS, and what must pass first. Why these tools: [[adr-016-open-source-ci-security-gates]].
The cause: [[init-loader-implant]].

## Shape

`.github/workflows/security.yml` is a **reusable workflow**. It runs on every push and pull request
and `deploy.yml` calls it and `needs:` it, so **nothing installs, builds or pushes until it passes**.
Every job reads files only; none runs `bun` or `node`, because the thing they hunt runs on those.

```
security gate → build image (load, not pushed) → trivy image scan → push that exact image → migrate/deploy
```

| Job | Blocks on |
|---|---|
| `implant-guard` | the `init` loader in any known shape |
| `supply-chain` | lockfile entries not from `registry.npmjs.org` with integrity; git/URL/file deps; install hooks in our `package.json` files; foreign registry in `.npmrc`/`bunfig`; any OSV **`MAL-*`** (known-malicious package, never baselined); new CRITICAL CVEs that have a fix |
| `secrets` | gitleaks over only the commits pushed. Whole history if the old head is gone (a force-push is how the implant came back) |

The image scan checks CRITICAL fixable CVEs and secrets at HIGH+. Pull requests into `main` run
every gate and the image build + scan, and **never push or deploy**. `id-token: write` is granted
only to the jobs that call AWS. Concurrency is per ref, so a PR run cannot cancel a deploy.

## Baselines

- `.trivyignore` — criticals present on 2026-12-12. **Ilmi's is empty**: no fixable critical was
  found. Anything added later needs a reason and a date on the line above, in review.
- `.github/trivy-ignore.rego` — ignore *policy* for whole classes that cannot apply in a container, passed to every Trivy call. Today one rule: `linux-libc-dev` (kernel headers; a container runs the host kernel). The Hadith Translation backend image scan was blocked by two such CVEs on 2026-12-12. Keep it to impossible-in-a-container classes; anything else goes in `.trivyignore` by id.
- `.gitleaksignore` — secrets already in history, by fingerprint. **Ilmi's is empty**: gitleaks found
  nothing in full history on 2026-12-12.

## When it fails

Never weaken a rule to get green. New CVE: upgrade, or baseline with reason and date. `MAL-*`:
remove the package and rotate every secret the runner could read. A real secret: **rotate it**, then
remove the commit; a confirmed false positive goes in `.gitleaksignore` by fingerprint, said so in
the commit message.

## Scanners

`.github/actions/install-scanners` installs Trivy, Gitleaks and OSV-Scanner from release assets
checked against **hard-coded SHA-256**. It is deliberately not `aquasecurity/trivy-action`, whose
tags were force-pushed to a credential stealer on 2026-03-19 (CVE-2026-33634). **Upgrade by hand**,
version and checksums together. Third-party actions are pinned to commit SHAs; Dependabot refreshes
them weekly with a 7-day cooldown.

## Related
[[adr-016-open-source-ci-security-gates]] · [[init-loader-implant]] · [[runbooks]] · [[known-issues]]
