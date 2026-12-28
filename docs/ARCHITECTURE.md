# Architecture

How Holt is built: what runs where, how a request is answered, and where each
kind of rule lives. Each domain's detail is in its runbook under
`docs/domains/`; this page points there rather than repeating it.

Holt is one business per deployment: its own database and its own
`Organization` row. Shared-database multi-tenancy is a rejected design
(`docs/DECISIONS.md` #1, `docs/TENANCY.md`). A store's branding, integration
keys and import mappings are rows (`AppSettings`, `IntegrationCredential`), so a
deployment is configured at runtime, not at build time.

## System Overview

```
                                  Docker Host
                    +-----------------------------------+
                    |                                   |
  iPad/Laptop ---->| Nginx (443) --> Next.js (3000)    |
                    |                 x APP_REPLICAS    |
                    |                    |              |
                    |                    v              |
                    |              PostgreSQL (5433)    |
                    |                                   |
                    +-----------------------------------+
                                    |
              Docker Compose (db, migrate, app, nginx, nginx-host)
```

This is the reference self-hosted topology: a single Docker host running the
Compose services (Postgres, a one-shot migration, the app, nginx, and a
loopback-only nginx for the host's own jobs), no load
balancer, no CDN, no external database. Simplicity is intentional — a single
store can run the whole stack on modest hardware (a NAS is enough). A larger
business runs the app as several processes on the same host behind the same
nginx (`APP_REPLICAS`); sizing, and what is not yet supported, is in
[HOSTING.md](./HOSTING.md). Central hosting runs one such stack per business — the same image,
each with its own database — many isolated deployments rather than one shared
cluster (see docs/TENANCY.md).

## Application Structure

A Next.js 16 application (the installed Next differs from older docs and model
training: read `app/AGENTS.md` before writing Next code).

- **Pages: App Router** (`src/app/`). Every screen is a server component that
  gates with `requirePage({ permission })` and renders a `"use client"` view.
  Route groups: `(dashboard)` carries the back-office chrome under `/app`;
  `(site)` is the public site and CMS; `portal/*` is the customer's no-login
  surface; `print/*` are bare render targets.
- **Pages Router** (`src/pages/`) holds only `_app`, `_document`, the sign-in
  pages under `auth/`, and the REST API.
- **REST API** (`src/pages/api/`) for mutations, exports, uploads, webhooks and
  shared endpoints, each wrapped in `requirePermission(key, handler)`.
- **tRPC** (`src/server/trpc/`, routers in `routers/`) for typed reads and
  writes, each procedure a `permissionProcedure(key)`.
- **Business logic** lives in `src/lib/`, never in a route or a component
  (CLAUDE.md rule 6). Routes and procedures do auth, call a lib function, and
  shape the answer.
- **Data**: Prisma (`prisma/schema.prisma`) on PostgreSQL 17, in every path.
  Migrations are SQL under `prisma/migrations/`, applied by `migrate deploy`.

```
Browser (iPad / laptop / handheld scanner)
    |
    v
App Router page (src/app/**/page.tsx) -- requirePage gate --> "use client" view
                                                                  |
                                     tRPC (src/server/trpc) <-----+-----> REST (src/pages/api)
                                                   |                          |
                                                   +------> src/lib <---------+
                                                               |
                                                               v
                                                    Prisma -> PostgreSQL 17
```

## Sign-in and permissions

- **Sign-in** is NextAuth with JWT sessions. The providers a deployment turns
  on are Google, Okta, Microsoft Entra (Azure AD) and, with
  `AUTH_LOCAL_ENABLED`, an email and password (`lib/auth/authProviders.ts`).
  The first administrator is made on the host with `npm run create-admin`.
- **Permissions are data.** What can be granted is code
  (`lib/auth/permissionCatalog.ts`); which role holds what is `Role` and
  `RolePermission` rows, seeded from the built-in roles in that file and
  editable per deployment in Admin › Setup › Roles. A store can add roles of
  its own. The Owner role grants everything, including permissions a later
  release adds (`Role.grantsAllPermissions`).
- **Every gate asks for a permission key**: `requirePermission` (REST),
  `permissionProcedure` (tRPC), `requirePage({ permission })` (pages). The
  menu shows what the viewer's permissions open (`lib/auth/navPermissions.ts`),
  so the menu and the gates cannot disagree.
- **The few gates still on a role list** are named in
  `app/__tests__/fixtures/role-array-api-routes.txt` (a list that may only
  shrink) and in `lib/auth/pagePermissions.ts`; they are why `StaffMember`
  keeps the `StaffRole` enum beside `roleId` (DECISIONS #17).
- **Manifests keep it whole** (rule 65): `pagePermissions.test.ts` binds every
  dashboard page to a key, and `apiRouteAuthorization.test.ts` /
  `trpcProcedureAuthorization.test.ts` hold every route and procedure.

Detail, including View as, the bootstrap rule and who may assign roles:
`docs/domains/staff-auth.md`.

## Domains

| Area | Runbook | Main code |
|---|---|---|
| Sales, quotes, orders, payments | `sales-orders.md`, `pos.md`, `returns.md` | `lib/sales/`, `lib/paymentService.ts`, `pages/api/sales/` |
| Catalog and pricing | `pricing-catalog.md` | `lib/pricing/`, `pages/api/pricing/` |
| Stock, counts, the handheld floor | `inventory.md` | `lib/inventory/`, `lib/scan/`, `app/(dashboard)/app/scan/` |
| Purchasing and receiving | `purchasing.md`, `edi.md`, `buyer-drafts.md` | `lib/purchasing/`, `pages/api/purchasing/` |
| Delivery and service | `service-dispatch.md`, `delivery-integrations.md` | `lib/fulfilment/`, `lib/serviceDispatchService.ts` |
| Customers and marketing | `customer-intelligence.md`, `mailchimp.md`, `interactions.md` | `lib/customers/`, `lib/leadScore.ts` |
| Books and reports | `accounting.md`, `reporting.md`, `commission.md` | `lib/reports/`, `lib/journalEntry.ts` |
| Imports | `imports-overview.md`, `import-pipeline.md` | `lib/imports/`, `lib/adapters/` |
| Integrations | `integrations.md` | `lib/integrationCatalog.ts` (`INTEGRATION_PROVIDERS`) |
| Automations, email, texts | `automations.md`, `email.md`, `sms.md` | `lib/automations/`, `lib/email/`, `lib/sms/` |

Which runbook covers which source files is `.claude/hooks/domain-map.txt`,
which the pre-PR doc gate reads.

## Data Flow: Pricing Import Pipeline

The most complex data path in the system:

```
  Vendor Price List (PDF/CSV/XLSX)
           |
           v
  PDF: POST /api/pricing/parse-pdf  ──>  lib/pricing/parsePriceBook.ts
       (vendor + type required)           registry first: wholesaleProfileFor(vendor)
                                            -> wholesale/columnGrid.ts (one engine,
                                               vendors declare themselves in wholesale/vendors/)
                                          then the legacy per-vendor readers
                                            (wesleyHallParser / gatCreekExtractor / crLaineExtractor / ...)
       400  unknown vendor or unsupported book type -- never a fallback reader
       422  zero rows, or the profile's edition check failed -- `diagnostics` says why
       200  rows + warnings
  CSV/XLSX: [Client] xlsx / papaparse -> vendor row parser
           |
           v
  [Client] Preview in ImportPreviewTable (a refused parse stays on the upload
           step with its diagnostics; Import is disabled at zero rows)
           |
           v
  POST /api/pricing/import/{wholesale-prices|foundations|fabrics|wood-prices}
           |
           v
  [Server] Zod validation
           |
           v
  [Server] Prisma $transaction (up to 300s)
  - Upsert PriceList
  - Upsert VendorPriceDimension + PriceDimensionTier
  - Upsert VendorStyle + Product (linked)
  - Upsert StyleGradePrice / StyleSpeciesPrice / StyleAxisPrice
  - Upsert VendorOptionGroup + VendorOption (from vendor seed config)
  - Upsert StyleOptionOverride (per-style surcharges)
           |
           v
  [Server] Audit log
           |
           v
  200 OK { success, stylesCreated, stylesUpdated, ... }
```

Key design decisions:

- **PDFs are parsed on the server** (`parse-pdf`, dispatching in `parsePriceBook.ts`) and the rows come back for preview; CSV and XLSX are read in the browser
- **Vendor-specific parsers** encode institutional knowledge about each vendor's price book format
- **Single transaction** ensures atomicity -- either the entire import succeeds or nothing changes
- **VendorStyle + Product** are created simultaneously. VendorStyle is the catalog template; Product is the materialized item linked via `vendorStyleId`

## Pricing models

Each vendor has a `VendorPricingModel` (`schema.prisma`, where each value is
defined), which decides the calculation path in `lib/pricing/priceCalculator.ts`.
`docs/domains/pricing-catalog.md` has the detail.

## API errors

REST routes answer errors through `lib/apiResponse.ts`: `{ error, code? }`.

- **A refusal the caller can act on is a 4xx with a message for them.** The
  route returns `badRequest` / `notFound` / `conflict` itself, or a library
  throws `ApiError` (status and message), or a typed error that the route
  catches and maps. Examples: `RefundError`, `VoidError`, `DeliveryFeeError`,
  `MoveModeError`, `PlaceError`.
- **Anything else is a fault.** `handleError(res, err, context)` logs it with
  its context (`logError`) and answers `500 { error: "Internal server error",
  code: "INTERNAL_ERROR" }`. The exception's text never reaches the response,
  because it can name Prisma models, columns and constraints, or carry a
  payment processor's own error (CLAUDE.md rule 11). Until 2026-10-30 the
  helper sent `err.message`. Two routes relied on that to show a refusal and
  now catch a typed error instead: voiding a payment that isn't pending, and
  an admin position edit to a place that can't hold stock.
- **tRPC follows the same rule** (`server/trpc/trpc.ts`, since 2026-11-21).
  A procedure refuses by throwing a `TRPCError` with a code and a message for
  the caller, and that message reaches the screen as thrown: `BAD_REQUEST`,
  `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, and an `INTERNAL_SERVER_ERROR` given a
  message of its own. Anything else a procedure throws, @trpc/server 11 wraps
  as `INTERNAL_SERVER_ERROR` whose message is the throw's own; the error
  formatter answers that one with the same `"Internal server error"`
  (`INTERNAL_ERROR_MESSAGE`, `lib/apiResponse.ts`), and the HTTP route's
  `onError` (`app/api/trpc/[trpc]/route.ts`) logs the original with
  `logError`. Until then a Prisma error inside a procedure reached the screen
  as its own text (the invoice composer shows `err.message`). A refusal still
  thrown as a plain `Error` reads as the fixed message too: Stripe not being
  configured, on the invoice's payment link, as the REST checkout routes
  already answered it. `__tests__/trpcErrorBodies.test.ts` drives the route
  with production's `NODE_ENV`; in development tRPC also adds the error's
  stack to the body.
- A route writing its own 500 follows the same rule.
  `__tests__/api500Bodies.test.ts` parses every route under `src/pages/api`
  with the TypeScript parser and refuses a 500 body
  (`.status(S).json/send/end(...)` where S can be 500, so `known ? 409 : 500`
  counts) that reaches an error's message or stack, `getErrorMessage(...)` or
  the caught error itself, directly or through the names it is built from.
  Names are followed to their declarations and every write to them in the same
  file: an assignment to the name or to a property under it
  (`results.error = ...`), `x.push(...)` and its kin, and
  `Object.assign(x, ...)`. The caught error is a catch clause's, or the one a
  promise hands its rejection handler (`.catch((e) => ...)`). Fixtures pin each
  shape. `apiResponse.test.ts` holds `handleError` to it. Until 2026-11-21 the
  tripwire read only the body's own text, and 29 routes put `err.message` into
  a 500 through a variable it couldn't see; the version that followed only
  assignments to the name itself missed `diagnostics/lookup-test.ts`, which
  wrote the database's message into its result object and logged nothing.
- **What the tripwire cannot see**, each with a site in the tree today, not yet
  changed:
  - A value built in another module. The automation trigger routes
    (`automations/customer-level-recalc.ts`, `automations/lead-housekeeping.ts`,
    `automations/mailchimp-sync.ts`) answer a failed run with a 500 and the run
    itself, whose `errors` are the phases' own messages (`lib/automations/`).
  - Internals that are not an error's. `admin/database/restore.ts` answers
    psql's stderr as `details` in its two 500s, and the first of them logs
    nothing.
  - Also: the error of a callback that is not a promise's
    (`form.parse(req, (err) => ...)`), a status an error carries
    (`res.status(err.status)`), and a body handed to a function that sends it.
- Some of those 500s were refusals, and their messages went with them. Each
  is now decided before the work starts, or by a typed error, and answered
  with a 4xx:
  - **An upload the parser refuses is a 4xx that says what to fix.**
    formidable refuses by failing `parse()` with an error coded 4xx; an upload
    route's catch asks `uploadRefusal(err, preset)` (`lib/secureUpload.ts`)
    first. A file over the size limit or one too many files is a 413 that says
    the limit, an empty file a 400 "The file is empty.", too many form fields a
    413, a compressed body a 415 "Send the file without compressing it."
    (formidable inflates gzip, deflate and brotli bodies with no cap on what
    they inflate to, so `createSecureForm`'s form refuses one unread), and a
    body it can't read as a form (cut off on its way, no boundary,
    not multipart) a 4xx "The upload couldn't be read." formidable's
    `cannotCreateDir` is coded 409 but is the server's directory, so it stays
    a 500. A file of a type the preset does not take is dropped by its filter,
    so the route finds no file and answers a 400 naming the types it takes
    (`noFileMessage(preset)`: "Upload a .pdf file."), as the product picture's
    route does. Seven routes ask so far (the service sheet import, the two
    order-tool previews, the four purchasing PDF routes); the other upload
    routes still answer a refused upload with their 500, or with formidable's
    own text in a 400, and "No file uploaded".
  - **No consignment vendor** is a 404 from `consignmentVendorOr404`
    (`docs/domains/consignment.md`).
  - **The email-marketing customer sync without its key or audience** is a
    400 from a typed error (`docs/domains/mailchimp.md`, "Audience sync").

## Database Schema Domains

| Domain | Key Models | Purpose |
|--------|-----------|---------|
| Catalog | Vendor, VendorStyle, Product, ProductVariant | Product catalog |
| Pricing | PriceList, VendorPriceDimension, PriceDimensionTier, StyleGradePrice, StyleSpeciesPrice, StyleAxisPrice | Multi-dimensional pricing |
| Options | VendorOptionGroup, VendorOption, StyleOptionOverride | Add-ons and surcharges |
| Taxonomy | Department, Category, Type | Product classification |
| Stock | InventoryPosition, StockMovement, StockLocation, PhysicalInventoryCount, InventorySnapshot | Stock as a ledger of movements, by place |
| Sales | Customer, SalesOrder, OrderLineItem, Payment, Invoice, Return | Quotes through delivery |
| Accounts | CustomerLedgerEntry, JournalEntry | What customers owe; the books |
| Purchasing | PurchaseOrder, PurchaseOrderItem, ReceivingRecord | Buying from vendors |
| Staff and access | StaffMember, Role, RolePermission, User, Account, Session | People, permissions, sign-in |
| Audit | AuditEntry | What was done, by whom (`docs/domains/audit.md`) |

## File Organization

- **Pages**: `src/app/(dashboard)/app/<section>/<feature>/page.tsx` (server)
  beside its `<Feature>View.tsx` (client).
- **API routes**: `src/pages/api/<domain>/<resource>.ts`.
- **tRPC routers**: `src/server/trpc/routers/<domain>.ts`, joined in `_app.ts`.
- **Libraries**: `src/lib/<module>.ts` or `src/lib/<domain>/`, camelCase.
- **Components**: `src/components/<domain>/<ComponentName>.tsx`. Back-office
  chrome is `src/app/(dashboard)/layout.tsx` (`AppShell` in
  `src/components/navigation/`).
- **Tests**: `app/__tests__/`, unit beside `integration/` (real Postgres).
- Every source file starts with its path: `// /app/src/path/to/file.ts`.

## Adding a feature

1. The model in `prisma/schema.prisma`, and a migration under
   `prisma/migrations/<timestamp>_<name>/migration.sql` (generate the SQL with
   `prisma migrate diff ... --script -o`, then prove it with `migrate deploy`
   on a fresh scratch database).
2. The logic in `src/lib/`, as pure functions where it branches (rule 14).
3. The permission it needs: an existing key, or a new one in
   `lib/auth/permissionCatalog.ts` with its built-in grants.
4. The route (`src/pages/api/`, `requirePermission`) or procedure
   (`src/server/trpc/routers/`, `permissionProcedure`).
5. The page: `src/app/(dashboard)/app/<section>/<feature>/page.tsx` with
   `requirePage({ permission })`, its view, and its line in
   `lib/auth/pagePermissions.ts`; a nav entry in `lib/auth/navPermissions.ts`.
6. Tests: unit for the logic, real-database integration for anything behind
   Prisma (rule 12).
7. The runbook its files map to in `.claude/hooks/domain-map.txt`.
8. The gates: `.claude/skills/pre-commit` and `.claude/skills/pre-pr`.

## Testing

Jest, in three projects: `unit` (no I/O), `integration` (real Postgres, in
`__tests__/integration/`) and `performance`. `npm test` runs unit;
`npm run test:integration` and `npm run test:coverage` (the merged gate) need
the test database. `npm run check:local` runs the local gate. CI:
`docs/CI-OPERATIONS.md`.
