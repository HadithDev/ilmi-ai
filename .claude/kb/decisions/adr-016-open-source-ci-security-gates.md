---
title: "ADR-016: Open-source scanners as CI gates, not GitHub Advanced Security"
updated: 2026-12-12
status: accepted
---

# ADR-016 — Open-source scanners as CI gates

## Context

A credential-stealing loader was planted in every repository, removed once, and re-entered by a
force-push ([[init-loader-implant]]). The only gate was a guard that recognises one attacker's
shapes; CI otherwise installed and built whatever the lockfile held and pushed it to ECR.

GitHub's own tools (CodeQL, dependency review, push protection) need Advanced Security, which is
paid on private repositories; every repository here is private. The standard Trivy action also had
its tags force-pushed to a credential stealer on 2026-03-19 (CVE-2026-33634).

Measured 2026-12-12: Ilmi had **0** fixable critical CVEs and **0** secrets in history; the two
sibling hadith repositories and MuslimTube did not.

## Decision

Run open-source scanners in the workflow, as a reusable `security.yml` that `deploy.yml` needs:
implant guard, supply-chain guard, OSV `MAL-*`, `trivy fs`, gitleaks. Build the image unpushed,
scan it, then push the same image. Install scanners by checksum, pin actions to commit SHAs, grant
`id-token` only to AWS jobs. Pull requests run everything except push and deploy. Detail:
[[ci-security-gates]].

## Consequences

**Given up:**

- GitHub's UI, alerts and code-scanning history; findings live in job logs.
- **Push-time blocking.** A secret is caught after the commit reaches the remote and must still be
  rotated.
- **Determinism.** A CVE published against an unchanged dependency can block a deploy until it is
  fixed or baselined in review.
- **Hands-off upgrades.** Scanner versions and checksums are bumped by hand.
- **CI minutes.** PR runs build and scan the image.
- **Static analysis.** Nothing here replaces CodeQL.

Because Ilmi's baselines are empty, the gate is at its strictest here: any fixable critical blocks.

**Revisit if** Advanced Security is bought; add it alongside, not instead.

## Related
[[ci-security-gates]] · [[init-loader-implant]] · [[decision-register]]
