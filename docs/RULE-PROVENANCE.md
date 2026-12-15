# Rule provenance

Where each rule in `CLAUDE.md` came from, and which numbers are contested.

**Why this file exists separately.** The constitution is read every session, so
it stays short (per `docs/FRAMEWORK.md`: move detail out, leave the rule). This
archaeology matters when a rule's origin is in question — not on every read.

**Where cited PRs and commits live.** This repository's history starts fresh on
2026-10-07. Pull requests #1-#235, issue numbers and commit SHAs cited anywhere
in the docs from before then refer to the private archive repository
`goetchstone/holt-archive`, not to this one.

## How the rules were recovered

`CLAUDE.md` was never a committed artifact. Dozens of code comments, tests and
runbooks cite `CLAUDE.md rule N`, but the file itself was excluded by
`.gitignore`, so no one could read what N said. Each rule was reconstructed by
grepping the repo for its citation context and cross-checking against the mature
sibling constitution in the predecessor repo, which Holt derives much
of its house style from.

**Numbers are preserved exactly as cited, and the list has gaps.** Where no
citation resolved to a number, nothing was invented to fill it. Missing: 2–4,
8–10, 15–17, 20–30, 32, 34–35, 38, 43–44, 46.

## Contested numbers — owner review wanted

Five numbers are cited in this repo for two different ideas. The better-evidenced
reading is what `CLAUDE.md` carries; the alternative is recorded here. If you
remember the original intent, this is the list to settle.

| # | Rule as adopted | Competing citation |
|---|---|---|
| 12 | Tests exercise actual behaviour | `customerLedgerBackfill.test.ts` cites 12 for "zero-amount events are skipped" — kept as a code comment there |
| 13 | Restoration migrations derive from an uncorrupted column | `apiResponse.test.ts` (structured logging) and `imports-overview.md` ("barcode non-uniqueness") also cite 13 — kept as runbook notes |
| 42 | One shared guard on every mutation path | The sibling repo's sequential numbering would place a different rule (import-runner behaviour tests) at 42; Holt's repeated direct citation won |
| 47 | Revenue queries include RETURNED | The sibling repo's `pre-pr` skill numbers a different rule 47 ("don't relitigate user-empirical claims"); Holt's code-level citation won |
| 49 | Self-heal as you go | `detailedSalesVendorPivot.test.ts` cites 49 for "vendor join required on pivot select" — kept as a `reporting.md` note |

**Rule 1 (KISS)** — **retired 2026-08-26**, on the invitation this entry
already extended. It had no surviving Holt citation, no incident, and no
enforcement home in a skill, hook or tripwire; it was carried by convention
from the sibling constitution. It was also the one rule that contradicted the
doctrine it sat under — a preference, not something an incident taught. The
number is retired, not reused; see `## Retired` in `CLAUDE.md`. (The single
`git grep` hit for "rule 1" is `sameDayRewriteCleanup.ts:59`, which refers to a
rule numbered locally inside that file's own comment, not to this one.)

**KISS reinstated as principle 11 (rule 66) — 2026-09-23.** Owner decision after
the VAL-04 incident (`docs/RULE-FEEDBACK.md`, 2026-09-23): a specified
`AppSettings` + Settings-UI design was shipped as env vars "to avoid a
migration". The reinstatement supplies the two things the retirement faulted — a
cited incident and an enforcement home (`.claude/skills/pre-pr` item 13) — and
reframes KISS as *simplest-faithful-to-the-specified-design*, so it no longer
reads as a bare preference. Number 1 stays retired; the principle returns under
11 / 66, never the old number.

**Rule 37** is evidenced only in Holt, with no sibling counterpart. It reads as a
specialization of rules 6 and 7 — and now sits beneath them, under principle 6
("one home per fact") in `CLAUDE.md`, with its number and its ten citations
intact. Kept rather than merged away because those citations point at concrete
instances (`permissionCatalog`, the runner registry, `SALES_REVENUE_STATUSES`)
that a reader arriving from one of them needs to land on.

## Origins

Rules recovered from the sibling constitution, evidenced in this repo:

| # | Evidence in this repo |
|---|---|
| 5 | `.github/dependabot.yml` |
| 6 | `src/lib/auth/roleDecision.ts` |
| 7 | `src/lib/integrationCatalog.ts`, `ticketContract.ts`, 10+ files |
| 11 | `BookingView.tsx`; the 500 clause: QUA-04, 37 sites in 32 routes put `getErrorMessage(err)` in a 500 body, two of them public; `__tests__/api500Bodies.test.ts` |
| 12 | `__tests__/invoiceAuthoring.test.ts` |
| 13 | `docs/domains/import-pipeline.md` |
| 14 | `buyerDraftRequestBody.ts`, `timeEntries/duration.ts`, 30+ files |
| 18 | `docs/domains/imports-overview.md`, `time-tracking.md` |
| 19 | `docs/domains/imports-overview.md` |
| 33 | `src/lib/reports/*`, `docs/domains/reporting.md`, 50+ files |
| 36 | `docs/WORKFLOW.md`, `.github/pull_request_template.md` |
| 40 | `sales-orders.md`, `import-pipeline.md` |
| 41 | `homeAccessoryOrders.ts` (explicit same-number acknowledgment), `BuyersReportView.tsx` |
| 45 | `.github/pull_request_template.md` ("## Trace (Rule 45)") |
| 48 | `.github/pull_request_template.md` ("## Scans: lint, Semgrep, OSV, CodeQL (Rule 48)") |
| 49 | `.markdownlint.json` header, verbatim |
| 50 | `balanceAging.integration.test.ts` |
| 51 | `imports-overview.md` quotes it verbatim; `balanceAging.ts` |

Rules evidenced only in Holt:

| # | Evidence |
|---|---|
| 31 | `historicalPoImport.ts` + tests, `docs/domains/buyer-drafts.md` |
| 37 | `src/lib/opportunityTiles.ts`, `docs/domains/reporting.md` |
| 39 | `adapters/legacyPos/runners.ts`, `shared.ts`, `docs/domains/purchasing.md` |
| 42 | `payPeriodLockGuard.ts`, `docs/domains/commission.md` |
| 47 | `frameSalesHistory.ts`, `reports.salesRevenueStatusFilter.test.ts` |

## Rules 52–60 — learned 2026-07

Each came from a specific failure in one working session.

| # | Origin |
|---|---|
| 52 | A `minimatch` override "verified" with `npm install` passed locally, then failed CI with `TypeError: minimatch is not a function` across the whole unit suite. The incremental install had a different tree than a clean one. |
| 53 | Same incident. `brace-expansion` 1.x exports a bare function; 2.x+ use named exports; `@babel/core` and istanbul call it as a function. A blanket override broke the coverage tooling. |
| 54 | The xlsx suppressions in `osv-scanner.toml` reached their `ignoreUntil` and correctly blocked a push. Re-verification confirmed the rationale still held — `package.json` still installs from the patched SheetJS CDN tarball — so the entry was renewed with the re-review recorded. A permanent ignore would have carried a stale claim indefinitely. |
| 55 | Three separate merge trains were blocked by freshly published advisories before the ordering was fixed: sweep first, then rebase the train. |
| 56 | The accounting gap table listed C1 daily reconciliation as "next" when `lib/dailyReconciliation.ts` had long since shipped. |
| 57 | `stripeLedgerWiring.test.ts` asserted against source text and went stale the moment payments moved behind a provider seam. It was replaced with behavioural tests against a fake provider. |
| 58 | The TLS/certbot configuration could not be exercised without a real domain and certificate. The PR said so rather than implying it was tested. |
| 59 | Local databases outside the seed allowlist hold restored production-shaped and seeded data alongside the test database. |
| 60 | The payment-provider seam: an organization switching processors must still refund historical payments through the processor that captured them. |

## Rule 66 — learned 2026-09

| # | Origin |
|---|---|
| 66 | VAL-04 shipped a specified `AppSettings` + Settings-UI design (Google Drive projects folder / Slides template) as env vars, justified in the PR body as "to avoid another migration". The owner corrected it to the specified design and directed that KISS — retired 2026-08-26 — return as fundamental. Reinstated as principle 11; enforced at `.claude/skills/pre-pr` item 13. |

## Rule 67 — learned 2026-12

| # | Origin |
|---|---|
| 67 | An outside review of `schema.prisma` read two comments as fact and both were false: "334 of 335 API routes still gate on the enum" (two did) and DELIVERED "NOT YET IMPLEMENTED" (built). The sweep that followed corrected about seventy more: access gates, dead migration and runbook pointers, wrong defaults. Owner asked for a rule that comments stay short and useful to people and agents alike (ledger 2026-12-10). Under principle 6; enforced by `__tests__/commentDrift.test.ts` and `.claude/skills/pre-commit` item 12. |

## Rule 68 — learned 2026-12

| # | Origin |
|---|---|
| 68 | Four fix PRs in four days closed the same shape: a read that decides a write, made before the write's lock. A payout overlap was checked before its transaction and a half-month was paid twice (#161). A till's expected cash was summed before the close, and a payment read the till as open with no lock (#162). The ledger read a customer's balance unlocked inside its transaction and lost one of two payments (#163). The last-admin guard ran outside any transaction and two admins each switched the other off (#148). In each the guard was shared and on every path, so rule 42 held. The shape goes back to #119's payment races, and ROADMAP tracks more sites. Found by the improver pass of 2026-12-15 (ledger entry of that date). New principle 12; enforced at `.claude/skills/pre-pr` item 16, with the second-connection race tests as the instrument and `__tests__/advisoryLockSpaces.test.ts` holding the lock spaces. |
