# syntax=docker/dockerfile:1.7
#
# One image, three roles. The role is selected by the `command` override in
# each ECS task definition — the same mechanism the upstream backend uses to
# run six processes from a single image.
#
# ── Why the build stage is pinned to the builder's own architecture ──────────
# The cluster is Graviton, so the runtime must be linux/arm64. Building arm64
# on an x86 GitHub runner means QEMU emulation, which costs the upstream
# backend roughly forty minutes per build because `canvas` has to compile
# natively.
#
# This application has no native dependencies — Bun, Hono, neo4j-driver and
# ioredis are all pure JavaScript — so the build stage can run natively on the
# runner and emit portable JS, exactly as the upstream frontend does. Only the
# tiny runtime stage is arm64.
#
# If a native dependency is ever added, this stops being safe: drop the
# `--platform` line and accept the slow build, or move to an arm64 runner.

FROM --platform=$BUILDPLATFORM oven/bun:1-alpine AS build
WORKDIR /app

# Manifests first, so the dependency layer is cached independently of source
# churn. Every workspace's package.json must be listed — a missing one makes
# `bun install` resolve a different tree than the lockfile describes.
COPY package.json bun.lock ./
COPY apps/server/package.json        apps/server/
COPY apps/ingest/package.json        apps/ingest/
COPY apps/enrich/package.json        apps/enrich/
COPY apps/web/package.json           apps/web/
COPY apps/website/package.json       apps/website/
COPY packages/contracts/package.json packages/contracts/
COPY packages/core/package.json      packages/core/
COPY packages/ui/package.json        packages/ui/
COPY eval/package.json               eval/
RUN bun install --frozen-lockfile

COPY . .

# Bundle each entrypoint. The runtime stage then carries no node_modules and
# no source, which keeps the image small and the cold start short — the latter
# matters on every deploy and scale-out.
RUN bun build apps/server/src/index.ts            --target=bun --outfile=dist/server.js \
 && bun build apps/ingest/src/index.ts            --target=bun --outfile=dist/ingest.js \
 && bun build apps/enrich/src/index.ts            --target=bun --outfile=dist/enrich.js \
 && bun build packages/core/src/db/migrate.ts     --target=bun --outfile=dist/migrate.js \
 && bun build apps/server/src/ops/compare-models.ts --target=bun --outfile=dist/compare-models.js \
 && bun build apps/server/src/ops/search-eval.ts --target=bun --outfile=dist/search-eval.js \
 && bun build apps/server/src/ops/harvest-questions.ts --target=bun --outfile=dist/harvest-questions.js \
 && bun build apps/server/src/ops/import-tafsir.ts --target=bun --outfile=dist/import-tafsir.js

# The browser client, served by the server from its own origin — `apps/web`
# sets a RELATIVE API base on exactly that assumption, and until this stage
# existed the assumption was false and `/` returned a JSON 404.
#
# Vite, not `bun build`: the client needs Tailwind's plugin, React's JSX
# transform and hashed asset names, which the Vite config already sets up.
RUN bun run --filter @ilmi/web build


FROM oven/bun:1-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production

COPY --from=build /app/dist ./dist

# The client's static bundle. `WEB_ROOT` defaults to ./public, and the server
# skips the mount when this is absent — so an image built without this stage
# still serves the API rather than failing to boot.
COPY --from=build /app/apps/web/dist ./public

# The SQL migrations, which are READ FROM DISK at run time rather than bundled —
# drizzle's migrator opens `meta/_journal.json` and each .sql file itself, so
# bundling `migrate.ts` does not carry them along.
#
# Published at /app/drizzle, which is the first candidate
# `resolveMigrationsFolder()` in packages/core/src/db/migrate.ts probes. Move
# either without the other and the migrate task fails with
# "Can't find meta/_journal.json file" — and CI treats that as fatal, so the
# whole deploy stops.
COPY --from=build /app/packages/core/drizzle ./drizzle

# Drop privileges. Nothing here writes to the filesystem at runtime.
RUN addgroup -S ilmi && adduser -S ilmi -G ilmi
USER ilmi

EXPOSE 3000

# Overridden per task definition; this default makes `docker run` locally do
# the obvious thing.
CMD ["bun", "run", "dist/server.js"]
