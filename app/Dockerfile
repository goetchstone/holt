# app/Dockerfile
#
# Multi-stage build for Holt business management platform.
# Stage 1: Install dependencies (cached unless package.json changes)
# Stage 2: Build the Next.js application
# Stage 3: Production image with only what's needed to run

# ---------------------------------------------------------------------------
# Stage 1 -- Install dependencies
# ---------------------------------------------------------------------------
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS deps

WORKDIR /app

# Copy only the files needed for dependency installation.
# This layer is cached until package.json or package-lock.json changes.
COPY package.json package-lock.json ./

# --ignore-scripts skips postinstall scripts that try to compile native addons.
# The canvas override in package.json (→ empty-npm-package) prevents pdfjs-dist
# from pulling in native canvas. Do NOT use --omit=optional here — that strips
# sharp, which Next.js 15 requires for production image optimization.
RUN npm ci --ignore-scripts

# ---------------------------------------------------------------------------
# Stage 2 -- Build the application
# ---------------------------------------------------------------------------
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS builder

WORKDIR /app

# Pull in cached node_modules from deps stage
COPY --from=deps /app/node_modules ./node_modules

# Copy the rest of the application source
COPY . .

# public/ holds no tracked files (brand assets are per deployment and
# gitignored), so a fresh clone has no public/ directory at all and the runtime
# stage's COPY of /app/public fails. Create it if absent; existing files are kept.
RUN mkdir -p public

# Generate Prisma client (needs the schema file present)
RUN npx prisma generate

# Build Next.js
#
# `next build` type-checks the whole app, and with Node's default heap that runs
# out of memory ("Ineffective mark-compacts near heap limit"). `npm run build`
# now raises the heap itself (app/package.json, 2026-11-20, after CI's smoke job
# hit it); this ENV, kept for anything else this stage runs under Node, says the
# same. Scoped to this stage: the runtime image below keeps Node's default heap.
ENV NODE_OPTIONS=--max-old-space-size=6144
RUN npm run build

# ---------------------------------------------------------------------------
# Stage 3 -- Production image
# ---------------------------------------------------------------------------
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS runner

WORKDIR /app

ENV NODE_ENV=production

# Install runtime dependencies:
#   poppler-utils     -- PDF image extraction (pdfimages CLI)
#   su-exec           -- lightweight step-down from root to node user
#   postgresql-client -- pg_dump/pg_restore for database backup/restore
# These layers are static and must stay above the GIT_COMMIT ARG so they
# remain cached across deploys. Synology Docker lacks seccomp support, so
# re-running apk on every build fails.
# `apk upgrade` first: Alpine's fixes can land before a node:24-alpine digest
# carries them, and the image CVE scan reads what's installed.
RUN apk upgrade --no-cache && apk add --no-cache poppler-utils su-exec postgresql-client

# The base image ships the npm CLI, and its own bundled packages carry CVEs that
# Trivy reports against this image. Nothing here needs it once the build is
# done: the entrypoint and scripts/deploy.sh call node_modules/.bin/prisma, and
# CMD calls node_modules/.bin/next. Its own layer, so the apk layer above stays
# cached.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

# Copy the static public/ directory (served at the web root: brand assets,
# robots.txt, etc.). The directory must exist for Next.js production startup to
# scan it.
COPY --from=builder --chown=node:node /app/public ./public

# Create the data directory for user uploads (inventory photos, line drawings).
# Uploads live in /data/uploads rather than /public/uploads so Next.js does not
# try to scandir the Docker volume on startup (fails on Synology due to user
# namespace remapping). Files are served via /api/uploads/[...path].ts instead.
RUN mkdir -p /app/data/uploads && chown -R node:node /app/data

# Git commit hash, passed in via docker-compose build args.
# Exposed at /api/health so operators can verify which code is running.
# Placed after static RUN layers so changing the commit does not invalidate
# the apk/mkdir cache.
ARG GIT_COMMIT=unknown
ENV GIT_COMMIT=${GIT_COMMIT}

# Copy production artifacts, owned by the built-in node user (uid 1000).
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/.next ./.next
COPY --from=builder --chown=node:node /app/prisma ./prisma
# Help articles (GAP-30): read from disk at runtime by lib/help/articles.ts, so nothing
# imports them and they have to be copied like prisma/.
COPY --from=builder --chown=node:node /app/help ./help
# Prisma 7 reads the datasource URL from prisma.config.ts, not schema.prisma.
# Without this file the entrypoint's `prisma migrate deploy` fails with
# "datasource.url property is required" and the container never starts.
COPY --from=builder --chown=node:node /app/prisma.config.ts ./prisma.config.ts
COPY --from=builder --chown=node:node /app/next.config.js ./next.config.js

# Entrypoint runs as root to fix volume permissions, then drops to node.
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

EXPOSE 3000

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node_modules/.bin/next", "start"]
