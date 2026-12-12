# Operations Guide — Holt

This document covers everything needed to deploy, maintain, and recover a
self-hosted Holt deployment. Multi-tenant SaaS operations follow the same
fundamentals (Docker + PostgreSQL) but are centrally managed.

Throughout, replace the placeholders with your deployment's values:

- `<db-container>` — the database container name (e.g. `holt-db-1`)
- `<db-user>` / `<db-name>` — Postgres role and database
- `<your-domain>` — the public URL the app is served at
- `<deploy-path>` — where the repo lives on the host

## System Overview

- **Application**: Next.js 16 (TypeScript) running in Docker
- **Database**: PostgreSQL 17
- **Reverse Proxy**: Nginx
- **Host**: any Docker host, including a NAS running a container manager;
  nothing here is NAS-specific.

## Architecture (30-second version)

```
Internet -> Host -> Nginx (:80/:443) -> Next.js App (:3000, x APP_REPLICAS) -> PostgreSQL (:5432)
Host cron/deploy/restore -> nginx-host (127.0.0.1:8080) -> Next.js App
```

- Nginx terminates HTTPS on 443 and spreads requests across the app processes
  (`APP_REPLICAS`, one by default; docs/HOSTING.md)
- The app publishes no host port; the host's own jobs use `nginx-host`, a second small nginx on the
  loopback-only 8080 with no TLS, so they keep working when the public certificate does not
- Nginx allows 300MB uploads and 300-second timeouts for large imports (3600s on nginx-host)
- The app connects to PostgreSQL inside Docker on port 5432 (host port 5433)
- Database data is persisted in a Docker volume (`pgdata`)

## Credentials and Secrets

Holt splits secrets into two tiers:

**Bootstrap secrets (environment)** — needed before the database is reachable,
so they live in env files (never in git):

| File | Contents |
|------|----------|
| `.env` | `DATABASE_URL`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` |
| `app/.env.local` | `NEXTAUTH_SECRET`, `NEXTAUTH_URL`, `APP_ENCRYPTION_KEY`, `AUTH_LOCAL_ENABLED`; optionally Google, Okta or Azure AD sign-in keys |

**Integration credentials (database)** — Stripe, Mailchimp, FileMaker, GitHub
App, door-counter, and any other provider keys are entered at
**Admin → Settings → Integrations**, stored encrypted at rest (AES-256-GCM,
keyed by `APP_ENCRYPTION_KEY`), and decrypted only server-side at the point of
use. They are never returned to the browser in plaintext.

If `APP_ENCRYPTION_KEY` is lost, stored integration credentials cannot be
decrypted and must be re-entered. Back it up alongside the database.

## Deploying a New Version

```bash
cd <deploy-path>
git pull origin main
./scripts/deploy.sh
```

The deploy script:

1. Reads the current git commit hash (embedded for health verification)
2. Builds the Docker image
3. Restarts the `app`, `nginx` and `nginx-host` containers
4. Waits, then hits `/api/health` to verify

> On some older Docker hosts (including some NAS container hosts) BuildKit fails; set
> `DOCKER_BUILDKIT=0` before building.

If the health check fails, check logs:

```bash
docker compose logs app --tail=50
```

To roll back:

```bash
git log --oneline -5          # find the last good commit
git checkout <commit-hash>
./scripts/deploy.sh
```

## Running Database Migrations

Migrations are SQL files in `app/prisma/migrations/`. They are applied manually,
not automatically.

```bash
# Always back up first
docker exec <db-container> pg_dump -U <db-user> <db-name> > backup-$(date +%Y%m%d).sql

# Apply a migration
docker exec -i <db-container> psql -U <db-user> -d <db-name> < app/prisma/migrations/<migration_name>/migration.sql
```

**Rules:**

- Never edit a migration file after it has been applied
- Always back up before applying
- Test migrations against a copy of the data first if possible
- Run migrations before deploying the code that depends on them

## Database Backup and Restore

### Manual Backup

```bash
docker exec <db-container> pg_dump -U <db-user> <db-name> > backups/holt-$(date +%Y%m%dT%H%M%S).sql
```

### Restore from Backup

```bash
# Stop the app first
docker compose stop app nginx

# Drop and recreate the database
docker exec -i <db-container> psql -U <db-user> -d postgres -c "DROP DATABASE <db-name>;"
docker exec -i <db-container> psql -U <db-user> -d postgres -c "CREATE DATABASE <db-name> OWNER <db-user>;"

# Restore
docker exec -i <db-container> psql -U <db-user> -d <db-name> < /path/to/backup.sql

# Restart
docker compose up -d app nginx nginx-host
```

### Backup via API

There is also an endpoint at `GET /api/admin/database/backup` accessible to
MANAGER-role users. This returns a SQL dump as a downloadable file.

## Docker Services

| Service | Image | Ports | Purpose |
|---------|-------|-------|---------|
| `db` | postgres:17-alpine | 5433:5432 | Database (always running) |
| `migrate` | Built from `app/Dockerfile` | none | Applies migrations once, before `app` starts |
| `app` | Built from `app/Dockerfile` | none | Next.js application, `APP_REPLICAS` processes |
| `nginx` | nginx:1.30.5-alpine | 80, 443 | Public reverse proxy, TLS |
| `nginx-host` | nginx:1.30.5-alpine | 127.0.0.1:8080 | The host's own jobs (cron, deploy health gate, restore); no TLS |
| `app-dev` | node:24-alpine | 3000:3000 | Dev mode (profile: dev) |

**Volumes:**

- `pgdata` -- PostgreSQL data (critical, must be backed up)
- `uploads` -- File uploads at `/app/data/uploads`
- `app_node_modules` -- Dev mode only

**Useful commands:**

```bash
docker compose ps                    # Check running containers
docker compose logs app --tail=100   # App logs
docker compose logs db --tail=100    # Database logs
docker compose restart app           # Restart without rebuild
docker compose up -d --build app     # Rebuild and restart
docker compose down                  # Stop everything (data preserved in volumes)
```

## Environment Variables

### Root `.env` (Docker Compose)

```
DATABASE_URL=postgresql://<db-user>:<password>@db:5432/<db-name>
POSTGRES_USER=<db-user>
POSTGRES_PASSWORD=<password>
POSTGRES_DB=<db-name>
GIT_COMMIT=<set by deploy.sh>
```

### `app/.env.local` (Application bootstrap)

```
NEXTAUTH_SECRET=<random 32+ char string>
NEXTAUTH_URL=https://<your-domain>
APP_ENCRYPTION_KEY=<random 32+ char string; encrypts stored integration keys>
AUTH_LOCAL_ENABLED=true   # email and password sign-in

# Optional: an outside sign-in. These may instead be entered at
# Admin → Settings → Integrations, which wins over the env.
# GOOGLE_CLIENT_ID= / GOOGLE_CLIENT_SECRET=
# OKTA_CLIENT_ID= / OKTA_CLIENT_SECRET= / OKTA_ISSUER=
# AZURE_AD_CLIENT_ID= / AZURE_AD_CLIENT_SECRET= / AZURE_AD_TENANT_ID=
```

All other integration keys (Stripe, Mailchimp, FileMaker, GitHub App, etc.) are
configured at **Admin → Settings → Integrations**, not here.

## Health Check

```bash
curl https://<your-domain>/api/health
```

Returns `{"status":"ok"}` if the app is running and can reach the database.

## Authentication

Sign-in is NextAuth with four methods, each offered on the sign-in page only
when it is configured (`lib/auth/authProviders.ts`):

- **Email and password**, when `AUTH_LOCAL_ENABLED` is set. Each staff member's
  password is stored hashed on their staff record.
- **Google, Okta and Azure AD**, when all of a provider's keys resolve. Keys
  entered at **Admin → Settings → Integrations** win; the env vars above are
  the fallback.

Whatever the method, only an **active staff member** with that email gets in.
On a new deployment, before any admin exists, the first sign-in is let through
but can't make itself an admin: create the first one on the host with
`npm run create-admin <email> <password>` ([docs/DEPLOYMENTS.md](docs/DEPLOYMENTS.md)).
The detail is in [docs/domains/staff-auth.md](docs/domains/staff-auth.md).

If sign-in stops working:

1. Verify `NEXTAUTH_URL` matches the production URL.
2. Check that the person's staff record is active and carries the email they
   sign in with. The app log says `Sign-in refused: no active staff member for
   this email` when it isn't.
3. For a password: `AUTH_LOCAL_ENABLED` is set, and the person has a password.
4. For Google, Okta or Azure AD: the keys in Settings → Integrations (or the
   env), and the provider's redirect URI,
   `https://<your-domain>/api/auth/callback/<google|okta|azure-ad>`.

## Common Problems

### App won't start after deploy

```bash
docker compose logs app --tail=50
```

Usually a build failure or missing env var. Check for TypeScript errors in the log.

### Large import times out

The system supports imports up to 50MB and 5 minutes (300s). If an import exceeds this:

- Split the file into smaller chunks
- Check Nginx timeout settings in `nginx/nginx.conf`

### Database connection refused

```bash
docker compose ps db    # Is it running?
docker compose logs db  # Any errors?
```

If the volume is corrupted, restore from backup.

### "UNIQUE constraint violation" during import

Usually means the data has already been imported. The import endpoints use
upsert logic, but if the unique key has changed between schema versions,
duplicates can occur. Check the specific error message for which table and
constraint.

### Port 5433 conflict

The database is exposed on host port 5433 (not 5432) to avoid conflicts with any
Postgres running natively on the host. If another service claims 5433, update the
port mapping in `docker-compose.yml`.

## Monitoring

Currently manual. Check these periodically:

1. **Health**: `curl https://<your-domain>/api/health`
2. **Disk space**: `df -h` (host storage)
3. **Docker volumes**: `docker system df` (container storage)
4. **Database size**: `docker exec <db-container> psql -U <db-user> -d <db-name> -c "SELECT pg_size_pretty(pg_database_size('<db-name>'));"`

## Development Setup

For local development:

```bash
git clone <your-repo-url> holt
cd holt
cp env.example .env        # Edit with local DB credentials

# Option A: Docker dev mode (recommended)
docker compose --profile dev up

# Option B: Local Node.js
cd app
npm install
npx prisma generate
npm run dev
```

The dev server runs at `http://localhost:3000`. You need a running PostgreSQL
instance (either via Docker or local install).

## Code Quality Checks

Before every commit:

```bash
cd app
npm run validate    # lint + typecheck + format check
npm test            # Jest tests
```

These must pass. The production build skips TypeScript/ESLint checks, so
`validate` is the gate.

## Key Technical Decisions

- **App Router, REST and tRPC** -- feature pages render under `src/app/`; their
  views read and write through REST routes in `src/pages/api/` and tRPC
  procedures. The Pages Router keeps only `_app`, `_document`, the sign-in pages
  and the REST API ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)).
- **Prisma ORM** -- type-safe database access, migration management
- **Host port 5433** -- avoids conflict with a Postgres running natively on the host
- **50MB upload / 300s timeout** -- sized for vendor price book imports (large PDFs)
- **DB-backed integration credentials** -- providers are configured at runtime per
  organization, so one build serves many deployments without env churn
