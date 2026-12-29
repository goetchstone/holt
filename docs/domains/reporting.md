# Reporting

Sales dashboards, salesperson reports, consignment summaries, tax reports. All reports aggregate order line item data and must follow consistent filtering rules.

How every report page is laid out (tiles, charts, drill-down, Print and Excel): `docs/DESIGN.md`, "Report pages".

## The Cancelled Line Rule

**Every query that sums or counts line item amounts MUST use the shared counted-line filter.** No exceptions. That's `lineItemStatus: COUNTED_LINE_FILTER` in Prisma (`lib/salesOrderRevenue.ts`), `countedLineSql()` in a `Prisma.sql` template, or `countedLineSqlText()` in a query built as text (`lib/reports/revenueScope.ts`). This is CLAUDE.md rule 33.

It keeps ACTIVE and BACKORDERED lines (`COUNTED_LINE_STATUSES`), leaving out cancelled and replaced ones:

- **Cancelled lines,** from orphan cleanup or a cancel, keep their price and inflate totals if counted.
- **Replaced lines** keep their price too, and their replacement carries the same item.

Until 2026-11-10 the filter was `{ not: "CANCELLED" }`, which counted a replaced line and its replacement both: the order screen's total, Detailed Sales, Gross Margin, commission, the books and a customer's lifetime spend among them (`__tests__/integration/replacedLines.integration.test.ts`). No local database had a replaced line yet, so no recorded figure was wrong. `__tests__/reports.cancelledLineFilter.test.ts` fails on any file in `src/` that leaves out CANCELLED alone, unless it's listed with the reason it isn't a total, such as relinking lines to products.

## The Nullable-Column NULL Trap

Postgres uses three-valued logic. Any comparison against NULL evaluates to UNKNOWN, not FALSE. UNKNOWN propagates through OR/AND/NOT. WHERE clauses drop UNKNOWN rows silently. **A naked `not:` or `notIn:` filter on a nullable column will silently drop every row where that column is NULL.**

This bug class has hit the codebase three times so far:

| Field                          | Bug                                                                                                                                                                                          | Resolution                                                                                                                                                                                                              |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Payment.status`               | 2026-04-17: `status: { not: "VOIDED" }` excluded every legacy NULL row from till reconciliation.                                                                                              | CLAUDE.md gotcha. Use `OR: [{ status: null }, { status: { not: "VOIDED" } }]`.                                                                                                                                          |
| `OrderLineItem.productName`    | 2026-05-05: `where.NOT = { OR: [{ productName: { equals: 'Delivery Charge' } }, ...] }` silently dropped a few hundred ACTIVE rows (a material amount) where productName was NULL. | Restructured `buildLineItemWhere` in `lib/salesBySalesperson.ts` to `AND: [{ OR: [{ productName: null }, { AND: [per-name not-equals clauses] }] }]`. Tripwire tests in `__tests__/salesBySalesperson.helpers.test.ts`. |
| `OrderLineItem.lineItemStatus` | Schema declares non-nullable but tens of thousands of legacy rows hold NULL — same trap latent.                                                                                                               | Migration `20260505_backfill_lineitem_status_nulls` UPDATE-sets all NULLs to `'ACTIVE'`. Schema and data now agree, no code-level guard required.                                                                       |

**Canonical pattern for any new filter on a nullable column:**

```typescript
// equality where NULL should be treated as "matches" (rare):
{
  OR: [{ col: null }, { col: "X" }];
}

// inequality where NULL should pass through (common — "exclude rows
// equal to one of these specific values"):
{
  OR: [{ col: null }, { col: { not: "X" } }];
}

// for a list of values to exclude, wrap the per-value not-equals in AND:
{
  OR: [{ col: null }, { AND: [{ col: { not: "A" } }, { col: { not: "B" } }] }];
}
```

**Never use:**

```typescript
{
  NOT: {
    OR: [{ col: { equals: "A" } }, { col: { equals: "B" } }];
  }
} // NULL rows dropped
{
  col: {
    notIn: ["A", "B"];
  }
} // NULL rows dropped
{
  col: {
    not: "X";
  }
} // NULL rows dropped
```

If you find yourself writing one of those, check whether the column is nullable. The schema is the source of truth (`?` after the type means nullable in Prisma).

## The netPrice = Line Total Rule

**`OrderLineItem.netPrice` stores the LINE TOTAL, never the unit price.** Do NOT multiply `netPrice` by `orderedQuantity` in report calculations — that inflates totals for any multi-qty line item (rug pads by the sq ft, labor hours, etc.).

Correct: `SUM(netPrice) + SUM(vatAmount)` for an order total.
Wrong: `SUM(netPrice * orderedQuantity) + SUM(vatAmount)` — the 2026-04-17 bug that affected every balance display and 5 reports.

To get unit price, divide: `netPrice / orderedQuantity`.

**`OrderLineItem.cost` follows the SAME invariant: it is the LINE cost (already
multiplied by quantity), never the unit cost.** All readers sum it raw —
`journalEntry.ts` (COGS/Inventory postings), `dailyReconciliation.ts`,
`grossMargin.ts`, `topSellers.ts`, `buyersReport.ts`, `salesBySalespersonReport.ts`.
Write paths must multiply per-unit sources by quantity before storing
(`create-from-cart.ts`, `line-items.ts` add — both resolve a per-unit
`baseCost`), and the qty-edit endpoint scales `cost` proportionally with the new
quantity. Bug history (2026-06-10): the POS wrote unit cost while every reader
assumed line cost, and the designer dashboard compensated by multiplying ×qty —
both wrong, fixed together; tripwire `__tests__/designerDashboardCost.test.ts`.

Files that enforce this (audit regularly):

The report queries moved from REST routes under `pages/api/reports/` to tRPC
procedures in `server/trpc/routers/reports.ts`, which call the functions in
`lib/reports/`. Checked against source 2026-11-20:

- `pages/api/dashboard/sales-summary.ts`
- `lib/reports/salespersonDetail.ts` and `lib/reports/monthlyPerformance.ts` (both build their line filter with `buildLineItemWhere` in `lib/salesBySalesperson.ts`, which spreads `COUNTED_ITEM_LINE`)
- `lib/reports/designerDashboard.ts`
- `lib/reports/salesPerformance.ts`
- `lib/reports/detailedSales.ts`
- `lib/reports/salesDaily.ts`
- `pages/api/exports/windfall-sales.ts`

Files to audit (may aggregate without filtering):

- `lib/reports/taxSummary.ts` (sums invoice tax for orders in ORDER, FULFILLED or RETURNED; it reads invoices, not order lines, so it has no line filter to apply, but audit it when it changes)

## Order Status Filter

Sales reports include orders with status: ORDER, FULFILLED, RETURNED. Exclude QUOTE and CANCELLED.

Non-merchandise part numbers excluded from revenue totals: `DELIVERY CHARGE`, `HD-FREIGHT`, `LABOR-HD`.

### Canonical constant — `SALES_REVENUE_STATUSES`

Use `import { SALES_REVENUE_STATUSES } from "@/lib/salesOrderRevenue"` for any aggregation that asks "what did this customer / campaign / segment / department actually generate in revenue?" The constant is exactly `["ORDER", "FULFILLED", "RETURNED"]`. Negative netPrice rows on RETURNED orders (accounting-return rows) are what NET out the rewrite chain (base + return + rewrite). Filtering to just `["ORDER", "FULFILLED"]` silently double-counts every rewritten sale by the full base amount.

**User-reported origin** (2026-05-13): a customer's Mailchimp Campaign Impact line showed two orders well above her actual net spend. The gap was a single accounting return that the report's WHERE clause filtered out via `status: { in: ["ORDER", "FULFILLED"] }`. Fix swept five surfaces in one PR (Mailchimp list + detail endpoints, Wealth Insights, three customerLeveling raw-SQL sites).

**Legitimate narrower filters** — these are NOT bugs and intentionally exclude RETURNED:

| Surface                                             | Filter                   | Why                                                                                                                                                                                                                             |
| --------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lib/opportunityTiles.ts`                           | `["ORDER", "FULFILLED"]` | "Does the customer OWN this product today?" — returned items came back, so they don't own them.                                                                                                                                 |
| `pages/api/dispatch/*`                              | `"ORDER"`                | Dispatch boards filter active orders awaiting fulfillment.                                                                                                                                                                      |
| `pages/api/purchasing/needs-ordering.ts`            | `"ORDER"`                | Purchasing pipeline — RETURNED orders don't need PO matching.                                                                                                                                                                   |
| `pages/api/consignment/import/backfill-from-pos.ts` | `["ORDER", "FULFILLED"]` | Marks consignment items SOLD only when there's a positive sale. A returned consignment item should NOT be flagged SOLD just because an accounting-return row references it — return-detection elsewhere reverts it to ON_FLOOR. |

Each narrower-filter site has an inline comment explaining the choice so future grep audits can distinguish "intentionally narrower" from "forgot RETURNED."

**Tripwires**:

- `__tests__/reports.salesRevenueStatusFilter.test.ts` — source-text (B-) lists every revenue-aggregation surface and asserts each one uses the canonical constant or includes all three status values inline.
- `__tests__/integration/mailchimpAttributionRewriteChain.integration.test.ts` — real-DB (B) pins the actual money math against a fixture replicating the reported rewrite chain.

After deploying this fix (post-2026-05-13), run `POST /api/customers/recalculate-levels` once to update `Customer.lifetimeSpend` for every customer who had a rewrite or return in their history.

## Role Filtering

- Each report page takes a key (`PAGE_ACCESS` in `lib/auth/pagePermissions.ts`), and its data procedures and routes take the same one: View reports (`reporting.read`) for the everyday reports; View management reports (`reporting.management`) for the 17 store-wide ones; View financial reports (`reporting.financial`) for Balance Due Aging, Stale Quote Cleanup, Consignment Summary and Open PO Gaps; See customer lists (`marketing.lists`) for the Customer Report and Opportunities; and See wealth data (`customer.wealth`) for Wealth Insights. Until 2026-11-21 most of these were MANAGER/ADMIN, ADMIN or ADMIN/MARKETING role lists. By default MANAGER holds View reports and View management reports, not the financial reports, the customer lists or the wealth data.
- Who sees which report follows from those keys and the built-in grants (`BUILT_IN_ROLES` in `lib/auth/permissionCatalog.ts`), so a store changes it in Roles. By default the Reports hub shows each role these cards (verified against `PAGE_ACCESS`, `CARD_KEY_OVERRIDES` and `BUILT_IN_ROLES`, 2026-11-21):

  | Key                                                     | Built in for                                                                                    | Hub cards                                                                                                                                                                                                                                                                  |
  | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | View reports (`reporting.read`)                         | Owner, Administrator, General Manager, Manager, Department Head, Buyer, HR, Designer, Marketing | Designer Dashboard, Sales by Salesperson, Detailed Sales Report, Weekly Summary, Oversold, On hold, Referrals, Stock and Space, Transfers, Tax Summary, Till Reconciliation, Mailchimp Campaign Impact; Mailchimp Activity Log also needs View customers (`customer.read`) |
  | View management reports (`reporting.management`)        | Owner, Administrator, Manager                                                                   | Comparative Sales, Sales Explorer, Gross Margin, Inventory Health, Aged Stock, Inventory Value, PO Sell-Thru, Top & Bottom Sellers, Returns Analysis, Unclassified Returns, Unmapped Payments, Pipeline Opportunity, Buyers Report, Service KPIs, Store Traffic            |
  | View financial reports (`reporting.financial`)          | Owner, Administrator                                                                            | Balance Due Aging, Stale Quote Cleanup, Consignment Summary, Open PO Gaps                                                                                                                                                                                                  |
  | See customer lists (`marketing.lists`)                  | Owner, Administrator, Marketing                                                                 | Customer Report, Opportunities                                                                                                                                                                                                                                             |
  | See wealth data (`customer.wealth`)                     | Owner, Administrator, Marketing                                                                 | Wealth Insights                                                                                                                                                                                                                                                            |
  | Manage client books (`sales.clients.manage`)            | Owner, Administrator, General Manager, Manager                                                  | Follow-Ups                                                                                                                                                                                                                                                                 |
  | Build your own reports (`reporting.adhoc`)              | Owner, Administrator                                                                            | Build Your Own                                                                                                                                                                                                                                                             |
  | See and run commission and pay (`staff.commission-pay`) | Owner (the owner tier)                                                                          | Pay Period Sales, Commission                                                                                                                                                                                                                                               |

  So a Designer, holding View reports and View customers, sees thirteen cards: the twelve View reports cards and Mailchimp Activity Log, with the salesperson reports scoped to its own numbers (it verifies them there). Department Head, Buyer and HR see the twelve, without Mailchimp Activity Log. Data Entry, Delivery & Dispatch, Customer Service, Register, Warehouse and Installer hold none of these keys. Pay Period Sales was tabled on 2026-05-29 (owner-only until rolled out; code parked). Team Commission was folded into Commission -> Locked Payouts on 2026-10-17 (`docs/domains/commission.md`). Monthly Performance and Salesperson Detail have no hub card (pages and procedures kept, on View reports).
- **Who counts as a "designer" on designer-based reports** is the `StaffMember.isDesigner` flag, NOT the auth `role` (2026-05-29). It's set on `/admin/staff` and drives the designer pickers (`GET /api/staff?isDesigner=true`), the pay-period confirm/issue grid, and the Commission Locked Payouts list. A selling MANAGER can be flagged in; an ex-designer flagged out — without touching their login role.
- A salesperson report scopes the caller to their own data unless they hold See every salesperson's numbers (`reporting.all-salespeople`), or, on Sales by Salesperson only, See customer lists (enforced in API)
- Reports hub cards follow each report page's key (`lib/auth/hubCards.ts`): a card shows only to a reader whose keys open that report. The Mailchimp Activity Log card also needs View customers (`customer.read`), the key of its data.

### Canonical auth shape for report API endpoints

**Use `requirePermission("<the report's key>", handler)` from `lib/auth/requireAuth.ts`** (`permissionProcedure("<key>")` for a tRPC procedure), with the key of the report's page — NOT a role list, and NOT a hand-rolled `getServerSession` + cast to `session.user.role`. The NextAuth session shape **does not include `role`** — the field lives on `StaffMember` and is queried by `userId`. Any handler that reads `session.user.role` directly gets `undefined` and 403s every authenticated user.

The helper also bakes in:

- The Owner (SUPER_ADMIN) holds every key through the wildcard
- Impersonation-cookie handling (`holt-impersonate`)
- The first-user bootstrap safeguard (if no privileged user exists, the role check is skipped so a new deployment's first user is not locked out; the first admin itself comes from `npm run create-admin`, see staff-auth.md)

Bug class hit prod 2026-05-28 on `/api/reports/traffic`. Source-text tripwire `__tests__/reportApiAuthShape.test.ts` now walks every file under `pages/api/reports/` and fails the suite if any of them reads `session.user.role` directly OR has no recognizable auth guard (`requirePermission`, `requireAuthWithRole`, `requireAuth`, or bare `getServerSession`).

Endpoints that only need auth-without-role (e.g. designer dashboards filtering to the caller's own data) can use `getServerSession(req, res, authOptions)` directly with a manual 401 — that's also caught by the tripwire as a valid guard.

## Salesperson Detail Drilldown

Four levels: Month -> Customer -> Order -> Line Items. A split sale shows this person's share of it at every level: `SalesOrder.splitWithId` names the partner and `splitPercent` the salesperson's share (GAP-07, commission.md "Split sales"; `creditShare` in `lib/commissionSplit.ts`). Until 2026-11-03 every split was half.

## Sales by Salesperson (HR comp)

Report at `/reports/sales-by-salesperson` for HR's compensation structure. Date-range totals with retail / cost / margin and a group-by toggle (salesperson / department / customer). Multi-select department + multi-select salesperson filters. Drill down to line items, export either view to CSV.

### Math

- Pure helpers in `lib/marginMath.ts` — `aggregateMargin`, `applyShare`, `formatMarginPct`, `imputeMissingCost`.
- `applyShare` scales BOTH retail and cost by a person's share of a split sale (the salesperson's `splitPercent`, the partner the rest; GAP-07), so margin % stays correct across partners. A split order's two rows take each side's share, and a drill-down into a person shows theirs. `aggregateMargin` uses `retail !== 0` (not `> 0`) so return-day rows with negative retail still produce a meaningful margin %.
- **`imputeMissingCost` (added 2026-04-29)** — when a line has non-zero retail but cost = 0 (the common shape for auto-created products without a vendor cost feed), treat its cost as `retail / 2` so margin reads as 50 % rather than the misleading 100 %. Sign-preserving (returns get the same treatment), idempotent on already-populated lines, idempotent on fully-zero lines. Apply BEFORE `applyShare` and `aggregateMargin` — it's a data-cleaning step. Order doesn't actually matter (a share scales both sides) but data-cleaning-first is the convention.

### Filtering and bucketing — match by name OR id

The the POS sales import only populates `SalesOrder.salesperson` (string), never `SalesOrder.salesPersonId` (FK). Verified 2026-04-29: nearly every April order had NULL `salesPersonId`. Any salesperson-aware filter or bucketing MUST match both:

- Use `applySalesPersonFilter(orderWhere, { ids, names })` from `lib/salesBySalesperson.ts`. It emits one OR clause per name (Prisma `in` is case-sensitive on string columns; each name uses `equals` + `mode: "insensitive"`).
- Use `effectiveStaffId(order, idByLcName)` in `bucketBySalesperson` — when the FK is null but the name matches a known staff `displayName`, route the order into the same `sp-${id}` bucket as FK-linked rows. Without this, unlinked + linked orders for the same person split across two rows and the report grossly understates totals (the FK/name-split under-counting bug's root cause).
- For drilldowns: `narrowSalesperson` in `lib/reports/salesBySalespersonReport.ts` (the `salesBySalespersonItems` procedure) handles three group-key shapes: `sp-${id}` ORs in a `(salesPersonId IS NULL AND salesperson = displayName insensitive)` clause; `sp-name-${name}` is scoped to FK-null only (so bucket and drilldown stay consistent); `sp-unassigned` matches both fields null.

If you build a new salesperson-aware report, copy this pattern. Filtering only by FK silently drops nearly every imported order.

### Non-merchandise filter (HR comp vs. accounting view)

`buildLineItemWhere(departmentNames, includeNonMerch = false)` excludes `DELIVERY CHARGE`, `HD-FREIGHT`, `LABOR-HD` by default — the comp convention used by Monthly Performance. When the user toggles "Include delivery / freight / labor" on the report, `includeNonMerch = true` and the partNo filter is dropped, so totals reconcile to Detailed Sales. The CSV export header records which mode produced the file. The cancelled-line filter (rule 33) is unconditional — never optional.

### Role gate

- `resolveSalesPersonFilter({ seesEveryone, userId }, requestedIds)` returns both `resolvedIds` AND `resolvedNames` (looks up displayNames for the requested staffIds). The names are passed to `applySalesPersonFilter`.
- `seesEveryone` is `salesBySalespersonSeesEveryone` (`lib/reports/salespersonScope.ts`): See every salesperson's numbers (`reporting.all-salespeople`) or See customer lists (`marketing.lists`), asked in the gate's `also`. Holders of either (built in: Owner, Administrator, Manager, Marketing) see everyone; anyone else is locked to their own `staffId` + `displayName` server-side. Non-staff users get an empty response (returned as 200 with empty rows, not a 403).

### Tests and tripwires

- `__tests__/marginMath.test.ts` — A-grade pure-helper coverage of `aggregateMargin`, `applySplit`, `imputeMissingCost`, `formatMarginPct`. 21 tests.
- `__tests__/salesBySalesperson.helpers.test.ts` — A-grade coverage of `buildLineItemWhere` (8 tests) + `applySalesPersonFilter` (5 tests, the new shape).
- `__tests__/reports.cancelledLineFilter.test.ts` — rule-33 tripwire follows the `buildLineItemWhere` import path to the helper file and asserts the filter there. Explicit pin test on the helper itself so deletion fails loudly rather than silently weakening every endpoint that delegates to it.

### Cross-report sanity check (lesson learned 2026-04-29)

Any new report that aggregates sales totals must be cross-validated against an existing report (Monthly Performance / Detailed Sales) for at least one known salesperson before declaring done. The 2026-04-29 reconciliation bug shipped through three rounds of feature work because no one ran the new report side-by-side with Monthly Performance for a known name. A two-number diff would have caught the issue in 30 seconds. **Document the comparison in the PR body.**

### Reconciling against the POS's Salesperson Monthly Sales Table (lesson learned 2026-04-30)

Our Sales by Salesperson report and the POS's "Salesperson Monthly Sales Table" do NOT use the same attribution model. When a user reports "the totals don't match the POS," investigate before treating it as a bug:

| Behavior                                            | the POS monthly table                 | Our HR report                                                          |
| --------------------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------- |
| Split orders (`splitWithId` set)                    | **100 % to primary**, 0 to partner    | **50 / 50** between primary and partner (per HR comp convention)       |
| Late reassignments (lead transfer, designer change) | Reflected immediately in their report | Shows the attribution at time of last import; updates next nightly run |
| Register-only attributions (e.g. `StoreRegister1`)  | Not in their table                    | Appear as their own rows in our report                                 |

So differences fall into three predictable buckets:

1. **Paired deltas equal to half a known split-order total** — the POS's primary-only attribution. Confirmed example 2026-04-30: a split order between two designers produced an exact ± half-total swing.
2. **Paired deltas equal to a non-split order total** — late reassignment. Confirmed example: a reassigned order shows one designer as primary in our DB and another in the POS's table.
3. **Small unpaired residuals (<$100)** — register-row attributions the POS's table doesn't include.

Procedure for any "totals are off" report (use `psql` against a fresh prod backup):

1. Pull the POS CSV side-by-side and compute per-name deltas (full-outer-join on lower-trimmed name).
2. For each non-zero delta, look for a paired equal-magnitude opposite delta on another name.
3. Run a query for split orders + recent solo orders for those two names to identify the specific orderno producing the swing.
4. If every delta resolves to one of the three buckets above, **it is not a bug** — close as "attribution model difference, no fix needed." If a delta does NOT resolve to one of those buckets, dig further (could be a real cancelled-line / FK-resolution bug).

This procedure was applied 2026-04-30 to a user-reported April month-to-date discrepancy. All deltas resolved cleanly: no bug. The HR-side 50/50 split is the documented contract; report users compare against Detailed Sales (which doesn't apply the split) when they need a number that matches the POS.

## Key Files

- `server/trpc/routers/reports.ts` -- the report procedures (sales daily, tax summary, sales performance, sales by salesperson, detailed sales, designer dashboard, pipeline detail, buyers, and more), backed by `lib/reports/*`
- `pages/api/reports/` -- the 13 REST routes that remain: pipeline-reassign, factsalesday, on-hold, monthly-percentages, get-departments, stock-by, oversold, the CSV exports (traffic, sales-by-salesperson, detailed-sales), pay-period-sales confirm and report-issue, and opportunities log-send
- `pages/api/dashboard/sales-summary.ts` -- home page dashboard: each store's net sales today against the same
  date last year. Days are the BUSINESS day (`AppSettings.timezone` via `businessDayRange`; it was the UTC day,
  so an Eastern store's card read $0 from 8pm), 29 February compares with the 28th (`sameDateLastYear`), and an
  order is put on its linked store's card (`store.name`) before falling back to the `storeLocation` text.
  The page also shows a one-line total across all showrooms when there is more than one (2026-10-17).
- Business-day periods (2026-10-17): Monthly Performance, Salesperson Detail and Sales Performance cut their years,
  months and days at local midnight in `AppSettings.timezone` (`businessMonthRange`, `businessDayRange`,
  `businessDayKey`), and `lib/reports/dateRanges.ts` `getDateRanges(asOf, timeZone)` does the same for the MTD/YTD
  figures on Sales Performance and the Designer Dashboard. In UTC, an Eastern 9pm sale on the last of a month was
  reported in the next month. Tested in `__tests__/integration/reportsBusinessDay.integration.test.ts`.
  The Weekly Summary's week is store days too (2026-12-28, below). Imported orders store the start
  of their day in the same zone (`posDay`, `docs/domains/import-pipeline.md`), so they bucket on
  their own day: stored at 00:00 UTC they read as the evening before.
- `pages/reports/` -- 23 report pages
- `components/report/` -- shared report components (KpiCard, ReportSection, ReportTable with `render` prop for JSX cells)

## Verification Checklist

- [ ] Any new report aggregating line items uses `...COUNTED_ITEM_LINE` (or `countedItemLineSql` in raw SQL), never `{ not: "CANCELLED" }` (rule 33)
- [ ] Order status filter includes ORDER, FULFILLED, RETURNED (not QUOTE, CANCELLED)
- [ ] Non-merchandise partNos excluded from revenue totals
- [ ] A new report page has a `PAGE_ACCESS` key, and its Reports hub card follows it (`hubCards.test.ts`)
- [ ] Split sales properly halve amounts (check `splitWithId`)

## Test Coverage

Covered: `designerDashboardDates.test.ts` (date range logic)

Gaps: No test verifies that report endpoints include the cancelled-line filter. A CI grep check would catch regressions.

## Available Reports

The page key below is what each report's page requires (`PAGE_ACCESS` in `lib/auth/pagePermissions.ts`). Since 2026-11-21 the report's card on `/reports` follows it (`lib/auth/hubCards.ts`), so a card shows exactly to whoever can open the report; before, each card carried a `roles` list. Server APIs may have stricter or laxer gates (see "Per-Report Notes" below). When the two diverge, the API gate is the authoritative limit on data exposure.

View reports (`reporting.read`) is built in for every role with Reports in its menu: Owner, Administrator, General Manager, Manager, Department Head, Buyer, HR, Designer and Marketing. Designers get the sales-attribution reports because they need to see their own numbers (server-side scope-locks them to self).

| Report                           | Path                                             | Page key (its card follows it)                                   | Server Gate                                                                                                      | What it shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Designer Dashboard               | `/app/reports/designer-dashboard`                | `reporting.read`                                                 | `reporting.read` (scope-locked to self); avg margin: View cost                                                   | YoY snapshot for one salesperson: Sales / Quotes / Conversion / Avg Quote / House Calls. Furniture / Window / Rugs / Home Shop split + All Sales line.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Monthly Performance              | `/app/reports/monthly-performance`               | `reporting.read`                                                 | `reporting.read` (non-holders of `reporting.all-salespeople` scope-locked)                                       | Per-salesperson month-over-month vs goals, bonus calculation, quotes + converted count + open quote $ pipeline.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Salesperson Detail               | `/app/reports/salesperson-detail`                | `reporting.read` (hidden from nav 2026-05-29)                    | `reporting.read` (non-holders of `reporting.all-salespeople` scope-locked)                                       | 4-level drilldown for one salesperson + year: month → customer → order → line item. Splits at 50%. Card hidden from the reports hub per owner direction; page/API retained.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Sales by Salesperson             | `/app/reports/sales-by-salesperson`              | `reporting.read`                                                 | `reporting.read` (scope-locked without `reporting.all-salespeople` or `marketing.lists`); cost/margin: View cost | HR comp report — date-range $ + cost + margin + qty. Group by salesperson / department / customer. CSV export.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Pay Period Sales                 | `/app/reports/pay-period-sales`                  | `staff.commission-pay`, the **Owner tier** _(tabled 2026-05-29)_ | `staff.commission-pay` (page + all APIs)                                                                         | _Tabled — hidden from everyone but the owner until rolled out; code parked, not deleted._ Designer's own sales for a **bi-weekly pay period** — order detail + period total + YTD-through-period. Split orders credited 50×. CSV export. Privileged roles pick any designer. **Sales only — no commission $** (commission stays on the SUPER_ADMIN surface). Period math: `lib/payPeriod.ts` (anchor `PAY_PERIOD_ANCHOR_ISO`, 14-day windows); totals reuse `sumDesignerSales` so they match the commission engine. Confirm/lock ledger shipped (Slice 2): designer "Confirm these numbers" freezes their attribution for the period; manager grid + reopen. Report-an-issue flag shipped (Slice 3): designer flags wrong numbers (non-locking) → manager resolves. Both documented in `docs/domains/commission.md`.                                      |
| ~~Monthly Performance~~          | _hidden 2026-05-29_                              | —                                                                | —                                                                                                                | Hidden from the hub per owner direction (superseded by Pay Period Sales + the commission surface). Page + API kept in-repo (`/reports/monthly-performance`) in case it's revived.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Commission (was Team Commission) | `/app/admin/reports/commission-tiers?tab=locked` | `staff.commission-pay`, the **Owner tier**                       | `staff.commission-pay` (page + REST)                                                                             | Folded 2026-10-17: the Team Commission grid was a read-only copy of Commission -> Locked Payouts. `/app/reports/commission` redirects there.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Detailed Sales                   | `/app/reports/detailed-sales`                    | `reporting.read`                                                 | `reporting.read`                                                                                                 | Filterable in-depth table by store + date range + dept; drill-down to item + line. CSV export, store filter, department filter.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Gross Margin                     | `/app/reports/gross-margin`                      | `reporting.management`                                           | `reporting.management`; cost/margin: View cost                                                                   | Revenue, cost, margin $, and margin % for a date range, grouped by department or vendor. Cancelled lines excluded; rows at 90%+ margin are flagged as probable missing product cost, not real profit. Engine: `lib/reports/grossMargin.ts` (DB GROUP BY).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Sales Explorer                   | `/app/reports/sales-explorer`                    | `reporting.management`                                           | `reporting.management`; cost/margin: View cost                                                                   | Two periods side by side, pivoted by store, department, category or vendor, with variance and margin % at every level. Engine: `lib/reports/salesExplorerPivot.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Build Your Own (query builder)   | `/app/tools/query-builder`                       | `reporting.adhoc`                                                | `reporting.adhoc`; cost: View cost; export: Export data. Rows and totals: `tools.md`                             |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Top & Bottom Sellers             | `/app/reports/top-sellers`                       | `reporting.management`                                           | `reporting.management`; margin and the margin ranking: View cost                                                 | Best and worst products by revenue, units or margin for a date range. Without View cost a margin ranking is answered by revenue. Engine: `lib/reports/topSellers.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Inventory Health                 | `/app/reports/inventory-health`                  | `reporting.management`                                           | `reporting.management`; cost value, dead $, dead % and uncosted units: View cost                                 | On-hand valuation (units × cost: the landed cost, else the catalog cost, since 2026-10-30) by department/vendor plus dead-stock aging (on-hand with no recent sales) — where working capital is tied up. Engine: `lib/reports/inventoryHealth.ts`. See `docs/domains/inventory.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| PO Sell-Thru                     | `/app/reports/po-sell-thru`                      | `reporting.management`                                           | `reporting.management`; margin: View cost                                                                        | Pick POs by number → per-frame sell-through, margin, and realized retail since each line's receive date. Engine: `lib/reports/poSellThru.ts` + pure windowing in `lib/reports/poSellThrough.ts`; frame math reuses `lib/buyPerformance.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Comparative Sales                | `/app/reports/comparative-sales`                 | `reporting.management`                                           | `reporting.management`                                                                                           | Two date periods by store with $ + % variance. Optional dept filter. **Axper foot traffic per period** (visitors + traffic variance; conversion % = orders ÷ visitors shown only with no dept filter). Counter labels mapped to one store are summed into that store via `visitorsByStoreLocation` (`lib/storeTraffic.ts`). Persisted-traffic only — no live pull.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Weekly Summary                   | `/app/reports/weekly-summary`                    | `reporting.read`                                                 | `reporting.read` (`/api/dashboard/weekly`)                                                                       | Week-over-week: defaults to the last complete Sunday-aligned week, compares to the same week last year (−364 days, weekday-aligned so holidays line up). A week is Sunday to Saturday on the store's calendar: from its Sunday's start to the next Sunday's in `AppSettings.timezone`, half-open (`weekRange`); it ran Sunday 00:00 UTC to Saturday 00:00 UTC inclusive, which left out Saturday's register sales until 2026-12-28 (`weeklySummaryStoreWeek.integration.test.ts`). A `startDate` that isn't YYYY-MM-DD is a 400. Columns: This Week / Last Year / vs LY $ / vs LY %; the Company pivot adds Visitors + **Conversion %** (this + last year). Labelled "vs LY" (not "YoY", which read like a year's worth of data). **Conversion % = sales transactions (ORDER/FULFILLED) ÷ door visitors, whole-store — NOT affected by the department filter** (door traffic isn't dept-specific); `transactionsByStore` in `weekly.ts`. Goal/variance columns dropped from this report 2026-05-29 (kept in the legacy `/reports/dashboard`). Department filter is a `MultiSelectDropdown`. Calls `/api/dashboard/weekly?wow=1`, its query built and read by `lib/reports/weeklyDashboardQuery.ts` (one `departments` entry per name, so a name holding `&` or `,` filters whole; the legacy `/reports/dashboard` uses it too); date math `lib/weekOverWeek.ts`, rows `lib/weeklySummaryRows.ts`, traffic `lib/storeTraffic.ts`. |
| Mailchimp Campaign Impact        | `/app/reports/mailchimp`                         | `reporting.read`                                                 | `reporting.read`                                                                                                 | Every campaign ranked by attributed revenue (purchases within 30 days of open or click), broken down by department.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Mailchimp Activity Log           | `/app/reports/mailchimp/activity`                | `reporting.read`; the card also needs `customer.read`            | `customer.read` (`/api/mailchimp/activities`)                                                                    | Subscriber-level Mailchimp activities (opens, clicks, bounces).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Customer Report                  | `/app/reports/customers`                         | `marketing.lists`                                                | `marketing.lists`                                                                                                | Server-side paginated contact list with order history, spend, level, balance.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Tax Summary                      | `/app/reports/tax-summary`                       | `reporting.read`                                                 | `reporting.read`                                                                                                 | Tax collected by period, store and jurisdiction, sourced from invoices. An order with `SalesOrder.taxExemptReasonId` is filed under "Exempt - <reason>" before its district is looked at, because an exempt order still records the district it would have been taxed in (`lib/reports/taxSummary.ts`; until 2026-10-29 the district came first and the Exempt bucket was unreachable).                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Till Reconciliation              | `/app/reports/till-reconciliation`               | `reporting.read`                                                 | `sales.read` or `reporting.read` (`/api/tills`)                                                                  | End-of-day drawer counts and variances.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Wealth Insights                  | `/app/reports/wealth-insights`                   | `customer.wealth`                                                | `customer.wealth`                                                                                                | Windfall tiers, lifestyle signals, top customers. MANAGER removed 2026-04-17 (failure log).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Consignment Summary              | `/app/reports/consignment-report`                | `reporting.financial`                                            | `reporting.financial` (the server page); values: View cost                                                       | Inventory counts + vendor obligations across all consignment items by status + vendor.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Pipeline Opportunity             | `/app/reports/pipeline-opportunity`              | `reporting.management`                                           | `reporting.management`                                                                                           | Open quotes + orders by salesperson with conversion rates. Drilldown to quotes, manager notes, reassign inactive.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Opportunities                    | `/app/reports/opportunities`                     | `marketing.lists`                                                | `marketing.lists`; the wealth-based tiles and `wealthTier` also need `customer.wealth`                           | Customer lists worth emailing this week (dormant VIPs, big wallets with small baskets, second-home owners, missing-pieces, etc.).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Buyers Report                    | `/app/reports/buyers`                            | `reporting.management`                                           | `reporting.management`; sold cost and margin: View cost                                                          | On hand, on order, sold for date range. Pivot by department or vendor. Merchant-decision view. Managers keep it through View management reports, which they hold by default (the owner confirmed Managers keep it, 2026-10-02).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Stale Quote Cleanup              | `/app/reports/stale-quotes`                      | `reporting.financial`                                            | `reporting.financial`                                                                                            | Old quotes by age and value, for follow-up or closure.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Balance Due Aging                | `/app/reports/balance-aging`                     | `reporting.financial`                                            | `reporting.financial`                                                                                            | Unpaid balances on ORDER-status orders by age bucket. Excludes QUOTE.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Unclassified Returns             | `/app/reports/unclassified-returns`              | `reporting.management`                                           | `reporting.management`                                                                                           | B3 exception report: return-shaped lines booked on the default-restock assumption because no `Return` record classifies them (imported/historical returns, or a native `Return` not yet inspected). Date, order #, store, customer, amount, and why it's unclassified. Accountant's worklist to review before export.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| On hold                          | `/app/reports/on-hold`                           | `reporting.read`                                                 | `reporting.read`                                                                                                 | Every quote line holding floor stock for its customer today, soonest to end first: who it is for, who quoted it, what the quote really commits ("held 0 of 1" when the piece had already sold) and where it sits. A hold drops off the day after its last day. CSV at `/api/reports/on-hold?format=csv`. Detail: `docs/domains/sales-orders.md` → "Quote holds" (GAP-16).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Aged Stock                       | `/app/reports/aged-stock`                        | `reporting.management`                                           | `reporting.management`; cost: View cost                                                                          |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Inventory Value                  | `/app/reports/inventory-value`                   | `reporting.management`                                           | `reporting.management`; cost: View cost                                                                          |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Transfers                        | `/app/reports/transfers`                         | `reporting.read`                                                 | `reporting.read`; cost: View cost                                                                                |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Oversold                         | `/app/reports/oversold`                          | `reporting.read`                                                 | `reporting.read`                                                                                                 | Open stock shortfalls by product: the orders waiting and the quickest fix. Rows close themselves once covered, and a quote's once its hold ends (a quote needs only what it holds). "Last count off by" is the last posted count's difference at a place holding the product, so a miscount shows apart from an oversale. Detail: `docs/domains/inventory.md` → phase 11 and "The handheld floor".                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Referrals                        | `/app/reports/referrals`                         | `reporting.read`                                                 | `reporting.read`                                                                                                 | Customers, buyers and spend by how customers heard of the store (the store's own referral sources, plus "Not recorded") and by the customers who sent the most. Spend is `SALES_REVENUE_STATUSES` orders and `COUNTED_LINE_STATUSES` lines. All time. The page says where sources are set up: Admin › Setup › Referral sources (it said Settings until 2026-12-01, which has no such page). Detail: `docs/domains/customer-intelligence.md` → "The Customer Record" (GAP-08).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Stock and Space                  | `/app/reports/stock-by`                          | `reporting.read`                                                 | `reporting.read`                                                                                                 | Units and square feet inside a store or any place, grouped by the places in it, place type or a product field. See "Stock and Space" below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Open PO Gaps                     | `/app/reports/po-gaps`                           | `reporting.financial`                                            | `reporting.financial`; PO cost: View cost                                                                        | POs missing expected delivery date or vendor acknowledgement number.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

### Internal endpoints (no card; called by other pages)

Most of the `/api/reports/*` names below are now tRPC procedures on `server/trpc/routers/reports.ts` (`reports.salesDaily`, `reports.salesPerformance`, `reports.crossSell`, and so on) rather than REST paths; only the routes listed under Key Files as remaining in `pages/api/reports/` are still REST. The table names the report, not the transport. (`buyers/{positions,summary}` are `reports.buyersPositions` and `reports.buyersSummary`; `monthly-percentages` is still REST.)

| Endpoint                                                         | Used by                           | Purpose                                             |
| ---------------------------------------------------------------- | --------------------------------- | --------------------------------------------------- |
| `/api/reports/sales-daily`                                       | Dashboard widget                  | Daily totals by date + store                        |
| `/api/reports/factsalesday`                                      | Dashboard widget                  | Daily by department                                 |
| `/api/reports/sales-performance`                                 | Internal report                   | KPI dashboard                                       |
| `/api/reports/monthly-percentages`                               | Monthly Sales Percentages (Admin) | How the yearly sales goal splits across the months  |
| `/api/reports/get-departments`                                   | Filter dropdowns                  | Distinct department names with line-item activity   |
| `/api/reports/dormant-customers`                                 | Opportunities tile + standalone   | High-value customers who stopped buying             |
| `/api/reports/cross-sell`                                        | Opportunities tile                | Anchor-department buyers missing target departments |
| `/api/reports/pipeline-detail`, `/api/reports/pipeline-reassign` | Pipeline Opportunity drilldown    | Per-quote detail + manager reassign                 |
| tRPC `reports.buyersSummary`, `reports.buyersPositions`         | Buyers Report                     | Per-vendor / per-dept rollup                        |

`/api/goals` (Admin > Goals: company, department and category goals) and `/api/reports/monthly-percentages` are on "Change settings" (`admin.settings`), the key of their screens. Both were MANAGER/ADMIN role lists until 2026-11-21, so Managers lost API-only access; whether Managers should set goals is an owner question.

## Per-Report Notes

### Department reporting roles (Designer Dashboard + Cross-Sell)

Both reports read which departments they cover from `Department`, not from code:

| Column | Meaning |
| --- | --- |
| `reportGroup` | The Designer Dashboard column this department rolls up into. `NULL` excludes it from the per-category buckets — it still counts toward **All**, so the total keeps reconciling to Sales by Salesperson. |
| `crossSellTarget` | Offer this department to customers who have not bought from it. |
| `crossSellAnchor` | The department whose spend qualifies a customer for the Cross-Sell report at all. Exactly one. |

`lib/reports/reportTaxonomy.ts` loads these once per request. Before migration `20260821120000_department_report_roles` the names were hardcoded to one retailer's taxonomy, which meant any other deployment — **including the demo seed** — bucketed nearly everything into a single fallback column and got an empty Cross-Sell report with no error.

Two consequences worth knowing when setting this up:

- **A new department is excluded until it is given a `reportGroup`.** The old code sent unrecognised departments to a default bucket; new merchandise silently became revenue in a column nobody chose. `loadReportTaxonomy` returns `excludedDepartments` so the omission can be surfaced rather than dropped.
- **With no `crossSellAnchor` set, the Cross-Sell report says so** instead of rendering a zero that reads like a finding.

### Designer Dashboard / Monthly Performance / Salesperson Detail / Sales by Salesperson

These four salesperson-aware reports are subject to the **designer self-lock**: a caller who may not see every salesperson (below) gets their own numbers whatever they ask for. On the three single-salesperson reports `salespersonForCaller` (`lib/reports/salespersonScope.ts`, through `salespersonFor` in `routers/reports.ts`) substitutes their own staff record for the requested name; on Sales by Salesperson `resolveSalesPersonFilter` in `lib/salesBySalesperson.ts` substitutes their own staffId for any requested ids. They cannot view another salesperson's numbers via direct API call or URL parameter. By default that is every role that opens these reports except the Owner, Administrator and Manager, and Marketing on Sales by Salesperson: the Designer, General Manager, Department Head, Buyer and HR, and Marketing on the other three.

**Who may pick a salesperson (2026-11-18).** On Designer Dashboard, Monthly Performance and Salesperson Detail (the tRPC procedures in `routers/reports.ts`) this is the permission `reporting.all-salespeople`, "See every salesperson's numbers", not a role name; `lib/reports/salespersonScope.ts` is the one decision (holder: the salesperson they ask for; anyone else: their own staff record, whatever they send). It replaced a hardcoded MANAGER/ADMIN/SUPER_ADMIN set. Sales by Salesperson decides through `salesBySalespersonSeesEveryone` (`lib/reports/salespersonScope.ts`: See every salesperson's numbers or See customer lists), read by its summary, drill-down, CSV export and the page's picker prop, so Marketing keeps every salesperson there and only there; until 2026-11-21 it decided from the token role. The three single-salesperson views get their picker from their pages (a `canSeeAllSalespeople` prop), not the session role. Monthly Performance and Salesperson Detail are now `permissionProcedure("reporting.read")`, their pages' key.

**Split-order partner protection** (2026-05-05): when a designer view is locked, the bucketing logic also drops the _partner_ row of split orders so the partner's name + half-revenue never leaks. Privileged roles still see both buckets.

**Calculation**: `SUM(OrderLineItem.netPrice)` over orders in `[ORDER, FULFILLED, RETURNED]`, `lineItemStatus != CANCELLED`, excluding the 5 canonical delivery/freight productNames. For split orders, both primary and split-partner get 50%. See `lib/salesBySalesperson.ts` and the four "rules" sections at the top of this doc.

### Detailed Sales

Pivot by department or vendor; drill from dept row → supplier rows → line items. Default date range: yesterday. Store filter, department multi-select, vendor multi-select. CSV export at `/api/reports/detailed-sales/export`. Drill items at `/api/reports/detailed-sales/items`.

**Margin fallback chain** (added 2026-04-30 for line-cost-zero data): line.cost → product.baseCost × qty → retail/2 (50% imputation). See `imputeMissingCost` in `lib/marginMath.ts`.

**Editing a line's product.** A drilled line item's Edit dialog relinks it to a product, or creates one and links it, through the order's line route (`action: "relink"`). On an open sale that sells the new product at the line's price, so the route applies the discount policy and the dialog asks for a manager's PIN when it says so (`useDiscountApproval`; sales-orders.md, "Relinking an open line"). A line on a closed sale, the usual case here, relinks without asking. The dialog shows the server's own error message.

### Customer Report

Server-side paginated (50/page) — page numbers are query-param-driven so a customer search is bookmarkable. Includes `customerLevel`, `lifetimeSpend`, `creditBalance`.

### Wealth Insights

Reads `WindfallEnrichment` directly. Multi-select filters: tier (ULTRA_HIGH / VERY_HIGH / HIGH / AFFLUENT) × signal booleans (recentMover, recentMortgage, etc.) × customerLevel × customerGroup. CSV export.

### Opportunities

Tiles are pure helpers in `lib/opportunityTiles.ts`. Each tile produces a customer list backed by a Prisma where-clause. The page, the tile counts and the lists are See customer lists (`marketing.lists`). The wealth-based tiles (`usesWealthData`: big wallets, second home, landlord, boat crowd, life event) are only for a holder of See wealth data too, decided by one function, `tileOpenTo`: without the key they are left out of the counts and answer NOT_FOUND as lists, and no row carries `wealthTier`. Managers do not hold See customer lists by default, so they do not open the page; until 2026-11-21 they could fetch the tile counts by API. The Missing Pieces tile loads ProductPairing data at request time (async `buildWhere`).

### Buyers Report

Two pivot modes (Department / Vendor). Pivot helper in `lib/buyersRollup.ts`. Each row drills down: dept → category → type → product (or vendor → category → type → product). Period is configurable; default last 90 days.

### Pipeline Opportunity

Open quotes (status QUOTE) by salesperson. Conversion = `convertedCount / (convertedCount + quoteCount)` where converted are non-QUOTE statuses originating from a quote. Manager notes attach via `MANAGER_NOTE` interactions. Reassign-inactive moves stale quotes to a different salesperson.

### PO Sell-Thru

Manager picks real POs by number (comma-separated, up to 50) and gets a per-frame
table of ordered vs received vs sold. The defining behavior is **per-line
receive-date windowing**: each PO line's sell-through clock starts at that
line's earliest `ReceivingRecord.receivedDate` and runs to today — a frame with
no receipts shows no sales by design. Pure windowing math in
`lib/reports/poSellThrough.ts` (pre-windows sales, then hands them to
`computePerformance` from `lib/buyPerformance.ts` so the frame rollup /
stock-vs-special split / margin engine is reused untouched). Data assembly in
`lib/reports/poSellThru.ts`:

- Sales filter: `lineItemStatus != CANCELLED` + `SALES_REVENUE_STATUSES`
  (RETURNED included so rewrite chains net out).
- Stock vs special: products literally on the selected POs are stock; other
  frame-mate variants (customer-spec orders) count as special and don't drive
  the status badge.
- Consignment vendors are excluded **by relation** (`vendor:
{ consignmentReceipts: { none: {} } }`), never by vendor name — keep it
  white-label.
- Realized retail = soldRevenue / (baseRetail × qty) over priced units only;
  rows with missing line cost fall back to an assumed 50% margin and the UI
  marks them "(est)".
- Without View cost the frames carry only `FRAME_PUBLIC_FIELDS` (plus the
  realized retail ratio) and the rollup has no overall margin
  (`poSellThruForCaller`); the margin column and "(est)" note are hidden.

Tests: `__tests__/poSellThrough.test.ts` (windowing + realized retail +
input parsing).

### Stock and Space

Engine: `lib/reports/stockBy.ts` (`getStockBy`, pure `splitSpaceBy`); route
`/api/reports/stock-by`; page `/app/reports/stock-by`. Pick what to look inside —
every store, a store, or any place and everything inside it — and group by one
of `STOCK_BY_FIELDS`: the places directly inside (the stores, when looking at
everything), place type, department, category, type, vendor or collection.

- **Population.** Every `InventoryPosition` in scope, committed or free: a sold
  sofa still takes up floor until it leaves (principle 2). There are no line
  items in it, so rules 33 and 47 do not apply.
- **Space.** Each unit counts toward its nearest measured place (itself, or the
  closest place above it with `squareFootage`). That place's footage is split
  over those units by unit share, a v1 choice until enough products carry a
  footprint (rule 41). A measured place with nothing in it is "Empty space".
  Units with no measured place above them inside the scope are "Unmeasured
  units". A measured building above the place you look inside is not divided
  among its units.
- **Warnings.** A measured place inside another measured place counts that
  floor twice, and the report says which two.

Tests: `__tests__/splitSpaceBy.test.ts`,
`__tests__/integration/stockBy.integration.test.ts`.

### Aged Stock

Engine: `lib/reports/agedStock.ts`; tRPC `reports.agedStock`; page
`/app/reports/aged-stock`. How long uncommitted stock has been here, counted from
when it came onto the books. Inventory Health's "dead stock" is a different
question, how long since a product last sold, and the two disagree on purpose.

- **Population.** On the books with no customer's name on it: no sales order, and
  not in a place that holds customers' stock. It keeps display pieces, quarantine,
  returns and stock in transit, which aren't for sale right now and can still be
  old. Committed units are left out and reported as `committedUnits`, so the
  report's units plus those equal Inventory Health's units on hand (principle 2).
- **Age.** The journal says when units came in, not which unit is which, so the
  report assumes the oldest sold first: what's still here is the newest in
  (`layersOnHand`). `AGE_EFFECT` says what each journal reason does, one line per
  reason, so a new reason can't compile without saying. A receipt, return, opening
  balance, import or a count that found more starts an age. A move between places,
  an undone delivery or a return to the vendor (`VENDOR_RETURN`) doesn't. A receipt
  taken back cancels the receipt.
- **How far the claim goes (principle 5).** An opening balance or import only says
  when Holt first heard of the stock, so those are "at least" that old
  (`atLeastUnits`). Units no arrival accounts for are `noRecordUnits`, in no bucket.
- **Across all stores.** Age belongs to the product here, not to a store, because a
  transfer doesn't restart it and the journal can't say which units moved.
- Buckets are Inventory Health's windows (`agedStockShared.ts`). Cost only with
  "View cost"; rows go back to retail order without it.

Tests: `__tests__/agedStock.test.ts`,
`__tests__/integration/inventoryReports.integration.test.ts`.

### Inventory Value

Engine: `lib/reports/inventoryValue.ts`; tRPC `reports.inventoryValue`; page
`/app/reports/inventory-value`. What was on the books at the end of a past store
day, read back from the journal, for all stores or one.

- **Quantities are the journal's. Values are today's.** Holt keeps no history of
  cost and a freeze holds none, so this says how much stock was held in today's
  money, not what the balance sheet said. The screen says so beside the number.
  Valuing at the cost then is in `ROADMAP.md`.
- **Population.** The same as Inventory Health: every unit on the books, committed
  or free, in transit included. As of today it equals Inventory Health's units and
  values, and a test holds it to that.
- **What it can't answer.** A day before the journal's first movement gets
  `beforeJournal` and no numbers, not a zero. A future date is refused.
- `occurredAt` is when Holt was told, so a receipt entered late counts from then.

### Transfers

Engine: `lib/reports/transfersReport.ts`; tRPC `reports.transfersReport`; page
`/app/reports/transfers`. What moved between stores in a period, by route and one
by one.

- **Population.** A transfer belongs to the day it was sent (`shippedAt`, or its
  creation day if it never shipped). `moved`, the default, is `IN_TRANSIT` and
  `RECEIVED`. A draft moved nothing and a cancelled one came back, so each has its
  own view (`TRANSFER_VIEWS`) and neither is in those totals. Zero-quantity rows are
  out (rule 31).
- **A stuck transfer can't hide.** `in_transit` ignores the period, and
  `inTransitNow` reports what is still to arrive on every view.
- Totals and routes cover every match; the list stops at `TRANSFER_ROW_LIMIT` and
  the screen says so. Cost only with "View cost", at today's cost.

### Balance Due Aging

Filters `status: "ORDER"`: FULFILLED orders are paid in full by definition; QUOTE not yet a sale; CANCELLED out. Buckets (`bucketForAge`): 0–30 / 31–90 / 91–180 / 180+ days. It does **not** call `computeBalance()` (an earlier version of this note said it did). `lib/reports/balanceAging.ts` applies the same rule in its own query: lines with `COUNTED_LINE_FILTER`, payments without `PAYMENT_STATUSES_EXCLUDED_FROM_BALANCE` (null status kept), and Paid is net of refunds, a refund counting as money back whatever its stored sign (`Math.abs`), so Total − Paid = Balance Due. Until 2026-11-11 it added the stored refund amount, so an imported refund (stored negative) moved the balance the wrong way, by twice the refund, and Paid was shown before refunds. Whole dollars. Pinned by `customerTotals.integration.test.ts`.

### Weekly dashboard and a lead's spend

Both add up line totals, so both take `lineItemStatus: COUNTED_LINE_FILTER` (rule 33): the weekly dashboard's sales and its department list (`api/dashboard/weekly.ts`), and a lead's spend (`api/leads`), which also counts only sales (`SALES_REVENUE_STATUSES`, rule 47). Until 2026-11-11 a replaced line counted twice, a cancelled line counted, and a lead's customer with only a $5,200 quote read as $5,200 of spend and a Hot lead. A customer with only a quote still shows who wrote it.

### Open Orders: customer deposits

"Customer Deposits Outstanding" is what customers have paid on orders still open (`status: "ORDER"`): each order's payments by `countedPaymentWhere()` and `computeTotalPaid`, counting only orders with something paid (`lib/reports/openOrders.ts`). Until 2026-11-11 it summed the stored `SalesOrder.totalPaid`, which only the import writes, so a deposit taken in Holt never counted.

### Store days in the Tax Summary, Unmapped Payments, Open Orders and Open PO Gaps

A day read out of a column that holds moments is read on the store's clock (`AppSettings.timezone`): the Tax Summary's window and months (`Invoice.invoiceDate`), Unmapped Payments' window and first and last payment (`Payment.paymentDate`), and a PO's order date on Open Orders and Open PO Gaps (2026-12-29). They had cut UTC days, which put an invoice made on a January evening in February. A PO's expected date holds only a day (`docs/domains/purchasing.md`, "Expected Delivery Dates"), so Open Orders calls a PO late once the store's today is past it. A date that isn't a day gets a 400 that says `YYYY-MM-DD` (`routers/reports.ts`). `storeDayPoTaxReports.integration.test.ts` pins each.

### Unclassified Returns (B3 exception report)

Engine: `lib/reports/unclassifiedReturns.ts` (`getUnclassifiedReturns` / pure `buildUnclassifiedReturnsRows`). Lists every return-shaped line that the journal-entry generator booked on the default-restock assumption — i.e. `resolveReturnBookingPath()` (see `lib/journalEntry.ts` and `docs/domains/accounting.md` "Restock vs. writeoff branching") resolved to `UNCLASSIFIED_DEFAULT_RESTOCK` for that line. Reuses the SAME matching/classification helpers the JE uses, so the report can never disagree with what actually posted.

Scope: `SalesOrder.status = "RETURNED"` within the selected date range (equality on a non-nullable column — matches the convention in `lib/reports/returnsAnalysis.ts`, "a return = a line on a RETURNED SalesOrder"), each line filtered to `...COUNTED_ITEM_LINE` AND `netPrice: { lt: 0 }` (return-shaped lines only).

The three reporting invariants:

- **Counted-line filter (rule 33)**: `lineItems: { where: { ...COUNTED_ITEM_LINE, netPrice: { lt: 0 } }, ... } }` (`lib/reports/unclassifiedReturns.ts:188`). `lineItemStatus` is non-nullable in current data (migration `20260505_backfill_lineitem_status_nulls`), and `COUNTED_ITEM_LINE` is a positive `in` list plus `giftCardNumber: null` (a positive IS NULL match), so neither half is the NULL-trap case (rule 51).
- **Positive allow-lists, never `not`/`notIn` on nullable columns**: the order-level scope uses `status: "RETURNED"` (positive equality on `SalesOrder.status`, which is non-nullable with a default), not a negated filter. No nullable column in this report is filtered with `not`/`notIn`.
- **netPrice is the LINE TOTAL**: `amount` is `Math.abs(netPrice)` per line, never multiplied by `orderedQuantity`.

Gate: `permissionProcedure("reporting.management")` on the tRPC procedure, `requirePage(undefined, { permission: "reporting.management" })` on the page — matches Gross Margin / Returns Analysis. A MANAGER/ADMIN role list until 2026-11-21.

"Why unclassified" reasons (`explainUnclassified()`): "No Return record" (the imported/historical shape — the overwhelming majority of rows), "Return record(s) exist on this order but none link to this line — ambiguous match," or "Return record exists but hasn't been inspected/classified yet." All three book identically today (default restock); the report keeps the distinction visible for the accountant.

### Mailchimp Campaign Impact

30-day attribution window from each customer's **first** engagement with that campaign. Two modes via `lib/campaignAttribution.ts`:

- **last-touch** (default in both endpoints): each purchase credited to the single most recent engagement within window. Summed revenue = true sales. Use this for revenue rollups.
- **shared**: per-campaign non-exclusive credit. Use for conversion-rate comparisons across campaigns.

`excludeNewCustomerDays = 60`: drops customers whose `firstOrderDate` falls in the 60 days before a campaign's first engagement (would otherwise inflate the next campaign's numbers with walk-ins added to the list on first purchase).

### Designer Dashboard (special case: Sales-by-Salesperson HR view ≠ the POS Salesperson Monthly)

the POS credits 100% of split orders to the primary; we split 50/50. So three valid delta categories when reconciling to the POS's table:

- (a) paired equal-magnitude deltas = half a known split-order total
- (b) paired equal-magnitude deltas = a non-split order's total = late reassignment (the POS reflects immediately, our DB has the snapshot)
- (c) small unpaired residuals = register-row attributions the POS's table omits

Documented in CLAUDE.md gotcha "Reconciling against the POS's Salesperson Monthly Sales Table." Confirmed against April 2026 data — every delta resolved cleanly to one of those three buckets.

## Customer Levels in Reports

Customer levels (1=Occasional, 2=Frequent, 3=High Value, 4=VIP, Dormant) appear as a column on:

- Customer Report — text label in the Level column, server-side paginated (50/page)
- Wealth Insights — clickable level filter section alongside tier and signal filters. All three filter types are multi-select (combine tier + level + signal). CSV export includes level.

Levels are computed by `lib/customerLeveling.ts` with department-group-aware windows. See CLAUDE.md customer leveling gotcha for details.

## Pipeline Opportunity Report

Pipeline = open quotes only (not confirmed orders). Clickable salesperson rows expand to show individual quotes with: quote #, customer, date, age, value, items, last contact, and last note. Tap a quote row to expand its line items inline. Each drilldown has its own CSV export.

**Manager Notes**: Managers can add MANAGER_NOTE interactions to any quote from the drilldown. Select a quote, type a note, submit. The note appears in the Note column and on the order's interaction history (visible to the designer).

**Inactive Toggle**: Shows former employees with orphaned pipeline. Reassign panel lets managers bulk-move all quotes/orders from inactive to active staff.

**Archived Toggle**: Excludes archived quotes by default. Check "Include archived quotes" to see them.

**Last contact skips notes (GAP-36, since 2026-11-05).** `lastInteraction` is the newest
interaction that isn't a note (`isNoteSource`, `lib/interactionSources.ts`). It reads every
interaction on the quote, not the last three, so a run of notes can't hide a contact.
`lastNote` still shows the newest with text. `docs/domains/interactions.md` has the rule.

**APIs**: `GET /api/reports/pipeline-opportunity`, `GET /api/reports/pipeline-detail?salesperson=Name`, `POST /api/reports/pipeline-reassign`

## Follow-Ups Report (GAP-36, since 2026-11-05)

`/app/reports/follow-ups`, for `sales.clients.manage`, reading `reports.followUps` over tRPC
(`lib/followUpReportQuery.ts`). Every client with a follow-up date, and each salesperson's due and
scheduled counts, open quote value and contacts logged over 30 days. A date with a contact on or
after it reads "done" and isn't counted as outstanding. A row's value is open quotes'
`COUNTED_QUOTE_LINE` (rules 31 and 33). Archived quotes and sales aren't in it. Filters run in the
browser. `docs/domains/sales-orders.md` has who a date belongs to.

## ReportTable Render Prop

`ReportColumn<T>` now supports a `render` prop that returns JSX (links, badges). Takes priority over `format()` for display; `format()` still used for CSV export and sorting. Sorting uses raw row values, not formatted strings.

## Pipeline Date Handling

`daysBetween()` in the pipeline API uses `Intl.DateTimeFormat.formatToParts` to extract year/month/day in `America/New_York` timezone. Do NOT use `toLocaleDateString` + string concatenation — it produces unparseable strings on Node.js. The urgency badge on pipeline quote cards defaults to 0 ("Today") when both `daysSinceContact` and `daysSinceCreated` are null.

## Opportunities Hub

Marketing-director dashboard at `/reports/opportunities`. A single page replaces the old Dormant Winback + Cross-Sell reports and adds six new data-driven segments, plus a seasonal Christmas segment.

**Gate:** See customer lists (`marketing.lists`), page and procedures alike; the wealth-based tiles also need See wealth data (`customer.wealth`). Built in for Marketing (and Administrators and the Owner); not Managers.

**Architecture:** every tile is defined in one file — `app/src/lib/opportunityTiles.ts`. Each tile provides a Prisma `CustomerWhereInput` builder, plain-English copy, and a rough per-customer revenue estimate. CLAUDE.md rule 37: the tile list lives in one place; the procedures and the UI import from there.

**Endpoints:**

- tRPC `reports.opportunityTiles` — returns `{ asOf, tiles: [{ id, title, description, count, estPotential }] }`. Counts only, parallel queries, fast. `permissionProcedure("marketing.lists", WITH_WEALTH)`: the wealth-based tiles are left out for a caller without See wealth data.
- tRPC `reports.opportunityDrill` — returns the row list (Customer + lead score + optional wealth tier), on the same gate. A wealth-based tile answers NOT_FOUND without See wealth data, and `wealthTier` is left out for such a caller (`canViewWealth`), the same convention as the pipeline and customer-detail endpoints.
- `POST /api/reports/opportunities/[tileId]/log-send` — Run marketing (`marketing.write`); see "Logging a send" below.

**Tiles:**

| id                               | Title                                          | Filter in plain words                                             |
| -------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------- |
| `big-wallets`                    | Big wallets, small baskets                     | HIGH+ wealth tier, lifetime < $2k, has ≥1 order                   |
| `second-home`                    | They have a second home                        | multiPropertyOwner, lifetime < $5k                                |
| `landlord`                       | Landlord special                               | rentalPropertyOwner, lifetime < $5k                               |
| `boat-crowd`                     | Boat and lake house crowd                      | boatOwner, lifetime ≥ $500                                        |
| `single-department`              | Bought one thing, never came back for the rest | departmentCount = 1, lifetime ≥ $500                              |
| `welcome-back`                   | Welcome back — finish the set                  | First order in last 90 days                                       |
| `life-event`                     | Something big changed in their life            | recentMover OR recentMortgage OR liquidityTrigger                 |
| `dormant-vips`                   | Come back soon                                 | peak ≥ 3, current ≤ 1, no order in 12+ months                     |
| `christmas-lapse` (Oct–Dec only) | Christmas crowd is missing                     | customerGroup = CHRISTMAS, lastOrderDate < Sept 1 of current year |

**Adding a tile:**

1. Append an `OpportunityTile` object to `OPPORTUNITY_TILES` in `app/src/lib/opportunityTiles.ts`.
2. Add a test case to `app/__tests__/opportunityTiles.test.ts` asserting the filter shape.
3. That's it — the hub page and both API routes pick it up automatically.

**Seasonal gating:** a tile can expose `shouldShow(now): boolean` to hide itself outside a date window. Use this for segments that only matter part of the year. The `christmas-lapse` tile is the canonical example (visible Oct–Dec).

**What's intentionally NOT in the hub yet:**

- **Mailchimp API segment creation** — punted; CSV export is the MVP. User uploads to Mailchimp via their existing audience-import flow.
- **Campaign dedup / log** — Ship 2 will add a `CampaignTarget` table so each tile shows "last sent to this segment: N days ago" and export dedupes.
- **Product-pairing / Missing Pieces tile** — Ship 3 will add a `ProductPairing` admin page where the user configures "bought X, didn't buy Y within N days" rules; the new tile reads from that table.

**Retired cards:** the Reports index no longer surfaces Dormant Customer Winback or Cross-Sell Opportunity. The pages still respond at their old URLs (for bookmarks) with a banner at the top pointing to `/reports/opportunities`.

### Ship 2 — Campaign log + dedup (`CampaignTarget`)

One row per (tile, customer, send event). Powers two features:

1. **Per-tile "last sent" subline** on the hub. Each tile's `lastSentAt` is the max `sentAt` for that tile across all rows. UI thresholds:
   - `null` → "Never sent" (brand-gray)
   - Within 7 days → "Sent N days ago" (amber — avoid re-sending)
   - Older → "Last sent N days ago" (brand-gray)

2. **30-day dedup on the drill list** (default on). When the toggle is checked, customers with any `CampaignTarget` row for this tile within the last 30 days are excluded from the candidate list server-side via `where.id = { notIn }`. Toggle off to see them faded with a "sent Nd ago" chip.

**Logging a send:** the user explicitly confirms via the "Mark N as sent" button on the drill. CSV-click alone does NOT log -- the user might cancel an export or download for review without actually sending. `POST /api/reports/opportunities/[tileId]/log-send` with `{ customerIds, notes? }` records one row per ID. Capped at 10,000 IDs per call. `sentBy` is the session email.

**Pure helper:** `lib/campaignDedup.ts` exports `filterOutRecentlySent()` and `buildDaysSinceLastSentMap()`. The `[tileId].ts` drill endpoint uses `buildDaysSinceLastSentMap` to attach `daysSinceLastSent` to each row regardless of the dedup state.

**Indexes:** `(tileId, sentAt DESC)` for the hub counts, `(customerId, tileId, sentAt DESC)` for future per-customer audits ("which campaigns has this customer been on?").

**No historical backfill.** Log starts fresh the day the migration deploys.

### Ship 3 — Product pairings + Missing Pieces tile

**`ProductPairing` model** (migration `20260424_product_pairing`): defines "bought X, should buy Y" rules. Each row has a from-department/category and a to-department/category plus a window in days. A customer matches when they bought the from-side in the last `windowDays` and have NEVER bought the to-side.

Hardcoding pairings would rot with the merchandise mix, so rules live in a table the store edits in the admin UI.

**Admin UI:** `/admin/setup/product-pairings`, on "Manage configuration" (`admin.config`), page and API alike. `/api/admin/product-pairings` and `/api/admin/product-pairings/[id]` were an ADMIN/MARKETING role list until 2026-11-21, which Marketing could reach only by API, because the page and the Setup hub are `admin.config`. Whether Marketing should edit pairings again is an owner question. Standard list + modal CRUD. Dropdowns for from/to department, cascading dropdowns for category (populated based on selected department). Window defaults to 60 days. Leaving a category blank means "any category in this department." Seed rules on fresh installs: Bedroom → Bedding, Furniture → Home Acc/Rugs, Outdoor Furniture → Home Acc.

**Missing Pieces tile:** `lib/opportunityTiles.ts` exports `buildMissingPiecesWhere(pairings, now)` — a pure function that turns a list of pairing rules into a `CustomerWhereInput` with one `OR` clause per rule. Each clause is `salesOrders.some({ lineItems.some({ product in from dept/cat }) }) AND NOT salesOrders.some({ lineItems.some({ product in to dept/cat }) })`.

**Async tile signature:** the Missing Pieces tile reads `ProductPairing.findMany()` at request time, so its `buildWhere` is async. The `OpportunityTile.buildWhere` type was widened from `(now) => CustomerWhereInput` to `(now) => CustomerWhereInput | Promise<CustomerWhereInput>`. All existing sync tiles are unchanged; both API endpoints already `await` the call.

**Validation helper:** `lib/productPairingValidation.ts::validateProductPairingInput()` is a pure function the admin API endpoints use to sanitize CRUD payloads. Rejects missing names, identical from/to (same dept + cat), windowDays outside 1-730. 10 unit tests.

## Buyers Report

Merchant pivot dashboard at `/reports/buyers`, on View management reports (`reporting.management`, built in for the Owner, Administrator and Manager), page and procedures alike. One screen that shows **on-hand + on-order + sold** for a user-selected date range. Drills **four levels deep**:

- Department pivot: **Department → Category → Vendor → Part #**
- Vendor pivot: **Vendor → Department → Category → Part #**

Click any non-leaf row to drill in one level; click a breadcrumb to step back out. Leaf rows navigate to `/products/[id]` so the buyer can act on the SKU without leaving the flow. KPI cards and the Attention Panel **re-scope to wherever the user has drilled** — so "On Hand", "Sold $", "Margin", and the opportunity/dead-money lists all answer the question the buyer is currently looking at, not the whole store.

Built to answer the three questions a buyer asks every time they look at a vendor: _"how much do we have, how much is coming, how much did we sell?"_ — and the two buyer fears behind them: _"are we missing sales from understocking?"_ and _"how much dead money is sitting on the floor?"_ Those two fears get their own always-visible Attention Panel (below).

**Architecture:** one endpoint, one page, pure roll-up helper.

- `lib/buyersRollup.ts::buildBuyersRollup(facts, pivot, weeksInRange)` — pure reducer, no database access. Takes flat per-product facts and produces the 4-level tree via a `pivotPath()` function + recursive accumulation. Derived metrics (sell-through %, weeks supply, margin %) computed here with explicit null handling for the divide-by-zero cases. NULL dept/category/vendor at any level bucket into "(unassigned)" at that level. A leaf is a product, with its `productId`, or, with frames rolled up, a frame, which has none; non-leaves have `productId === null`. A product with a frame decision becomes a frame leaf, so `getBuyersSummary` builds decisions only when frames are rolled up (`buildFrameDecisions` takes no "off" switch). Until 2026-12-28 it built them always, so every leaf of the default view had no product id: the attention cards and the CSV came out empty and no row opened its stock by place.
- `lib/buyersAttention.ts` — the attention cards' rules, pure: `itemsUnder` (every item row in scope, products or frames), `attentionLists` (the whole lists, biggest first), `onHandCostOf` and `uncostedCount`.
- `lib/reports/buyersReport.ts` (`getBuyersSummary`, `getBuyersPositions`, shared by the page and its tRPC procedures) — parallel raw SQL for (1) floor and customer stock from `InventoryPosition`, with floor stock at its unit cost (`productCostSql`: landed cost, else catalog cost, as Inventory Health values it; units with no cost are left out of `onHandCost` and counted in `uncostedOnHand`), (2) received special orders, (3) on order, by `lib/purchasing/stockOnOrder.ts`, (4) sold qty + $ + cost + costEstimated from `OrderLineItem` honoring the cancelled-line rule and the netPrice-is-line-total invariant. Merges per productId, loads Product metadata **including `productNumber` and `name` for leaf rendering**, hands to the reducer.

**UI** (top to bottom):

1. **Filter bar** — date range, pivot, saved-view chips, Run.
2. **Breadcrumb** — `All › Furniture › Sofas › Wesley Hall`. Each crumb clickable.
3. **KPI strip** — On Hand / On Order / Sold Qty / Sold $ / Margin (Margin only with View cost). Re-scopes to drilled context.
4. **Attention Panel** — three cards (`lib/buyersAttention.ts`), scoped to the drilled context. Each counts and totals its **whole** list and shows the top five, with **Show all** for the rest; dead money's full list ends in a total row that matches the figure above it.
   - **Opportunity — running thin**: item rows with `weeksSupply < 2 AND soldQty > 0`, by soldQty. The "reorder now" list.
   - **Dead money — sitting too deep**: item rows with `onHand > 0 AND soldQty = 0`, by their floor stock at cost. The tied-up cost is that stock summed over the whole list, and names how many items have no cost. Without View cost the list goes by units on hand and has no figure.
   - **Hidden demand**: see Ship 2.5 below.
5. **Saved view chips** — All / Top sellers / Dead stock / Running low / New, not moving. Client-side recursive filters.
6. **Data table** — one level at a time (flat, no inline expansion). Click-to-drill. Leaf row click → `/products/[id]`.

**CSV export** dumps every item row under the current scope (a product, or a frame when rolled up) with breadcrumb path recorded in the `Scope` column. Buyers want rollups on screen, raw leaf rows in Excel. Without View cost the export has no Sold Cost, Margin %, Cost Estimated, On Hand Cost or On Hand Without Cost columns (it is built in the browser from a response that never carried them).

### Metric invariants

- **Sell-through %** = `soldQty / (soldQty + max(onHand,0) + max(onOrder,0))` — one decimal, bounded at 100%. Returns 0 when there's nothing to divide by.
- **Weeks supply** = `onHand ÷ (soldQty ÷ weeksInRange)` — null when there's no stock or no sales velocity.
- **Margin %** = `(soldTotal − soldCost) / soldTotal` — null when nothing was sold.
- **Sold Cost waterfall** (per line, then summed per product): `li.cost > 0 → li.cost`; else `p.baseCost > 0 → p.baseCost × orderedQuantity`; else `li.netPrice ÷ 2` as a last-resort **estimate**. Any product whose lines hit the retail/2 branch flips `costEstimated = true`, which rolls up through every node it contributes to. The UI marks margin with `*` and shows a legend under the table.
- **On order** = what's left to come on stock POs (`lib/purchasing/stockOnOrder.ts`): sent or a draft, not a return to the vendor, not a PO for a sale or a line for a sale's line, and each line's ordered less received never below zero, so a line received over its order can't cancel another's. Company-wide whichever store is picked: a PO imported from a POS names no ship-to store. Low Stock counts the same lines and shows drafts apart, so a product's on order here is Low Stock's on order plus on a draft, over all stores. The drill-down's **On order** and first ship date count the same lines; the date is the soonest PO still owing the item (`__tests__/integration/buyersOnOrder.integration.test.ts`).
- The margin and Sold Cost invariants describe what a View cost holder gets; without the key `buyersSummaryForCaller` drops the cost fields (`BUYERS_COST_FIELDS` in `lib/buyersRollup.ts`: sold cost, margin %, the estimate flag, on-hand cost and the units without one) at every depth and in the totals.
- **Date range defaults** to last 90 days. `weeksInRange` is rounded to whole weeks; minimum 1 to avoid divide-by-zero.
- **Product count at non-leaf cells** sums 1 per contributing fact (each distinct product). At leaf cells it's always 1.

### Ship 2.5 additions (shipped 2026-04-24)

**Customer Stock column** — splits `InventoryPosition` into floor stock (On Hand) and customer-allocated stock (Cust Stock). Single SQL using conditional `SUM(CASE WHEN ... THEN qty ELSE 0 END)`: On Hand is `freePositionSql()`, the SQL twin of the allocator's free-stock predicate (not committed to an order, not in a `holdsCommittedStock` place, in a sellable place type); Cust Stock is a flagged place or a `salesOrderId`. Quarantine and transit stock is in neither. Every position has a place, so the join is inner. Sums are sent as text, not `::bigint`, which rounded part rolls (a 12.625-yard roll read 13). Customer-allocated units aren't in the buyer's "available to sell" number but remain visible as a signal: `onHand=0, customerStock=3` means "people keep buying this, should we keep a floor sample?"

The split condition was `sl.name ILIKE 'customer%'` until 2026-08 — a POS location-naming convention hardcoded into shared reporting code, and this doc previously described it as a `salesOrderId` test, which it never was. It reads the `holdsCommittedStock` flag now, backfilled from exactly that string test so a POS-fed deployment's numbers are unchanged. The same flag drives the free-stock predicate in `lib/inventory/allocation.ts`, so the report and the POS cannot disagree about what is sellable — see `docs/domains/inventory.md` → "Two signals for 'spoken for'".

**Hidden demand Attention Panel** — third card (alongside Running Thin and Dead Money) surfaces leaves with `onHand = 0 AND (customerStock > 0 OR specialSoldQty > 0)`. Sorted by demand intensity. Direct "stock a floor sample" signal.

**New defaults** — date range now trails 365 days (from 90), pivot defaults to `vendor` (from `department`). 365d gives a full-season comparison for every category; vendor pivot matches buyer mental models (they work with vendor reps, not internal depts).

### Ship 2 additions (shipped 2026-04-24)

**Stock Sold vs Special Sold columns** — `soldQty` / `soldTotal` split into per-row `stockSoldQty`+`stockSoldTotal` and `specialSoldQty`+`specialSoldTotal`. SQL classifies each line via a `LEFT JOIN LATERAL` against `PurchaseOrderItem`. **A line is "special" iff the `PurchaseOrderItem` is on a `PurchaseOrder` whose `salesOrderId = li."salesOrderId"`** AND either (a) `poi.orderLineItemId = li.id` (direct link) OR (b) `poi.externalPorNo = li.porNumber` AND the POR is non-empty. The **same-SO requirement is load-bearing** — without it, the POS-reused POR strings false-matched across totally unrelated orders, classifying most of one apparel department as "special" when the real rate is a few percent (the same-SO POR false-match incident, fixed 2026-05-16 — see `__tests__/integration/buyersStockSpecialClassifier.integration.test.ts` for the pin). The drill-down no longer keeps a POR-chain exclusion of its own from on order: it counts on order as the summary does (`stockOnOrder.ts`), and on a restored POS dataset the exclusion matched no line. Inverted business meaning per department type:

| Dept type                                                                                          | Expected ratio          | Signal when Special is HIGH        | Signal when Stock is HIGH |
| -------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------- | ------------------------- |
| Furniture / Windows (special-order-first)                                                          | Special >> Stock normal | Frame is selling — keep showing it | Rare, notable floor turn  |
| Traditional stock (Home Acc, Bedding, Bath, Children's, Floral, Prints, Mirrors, Tabletops, Lamps) | Stock >> Special normal | **Emerging trend** — stock deeper  | Good — stock bet paid off |

**Frame rollup (data-driven)** — `lib/frameRollup.ts`, 16 tests. No hardcoded vendor registry. At query time:

1. Strip the `<vendorPrefix>-` (everything before first `-`) from each SKU.
2. If the vendor's remaining vendorSkus have no hyphen substructure → vendor is flat, no rollup.
3. Otherwise compute `avg configs per root` (root = vendorSku with last segment removed). If ≥ 1.5 AND ≥ 5 products → vendor is "configurable" → collapse SKUs sharing the same root into a single frame leaf.
4. Frame-leaves have `productId = null` + `productCount = variant count` (not a real product to navigate to). "(N variants)" badge rendered next to the name.

Self-adapts to new vendors. Toggle-gated ("Roll up frames" checkbox in the filter bar; defaults OFF). Threshold tunable via `MIN_CONFIGS_PER_ROOT` in the lib.

**Department hint banner** — when drilled to a recognized department, a contextual banner appears above the KPI strip:

- **Christmas**: "Active season Oct 1 – Jan 31" + one-click **Apply season range** button (last completed season).
- **Outdoor / Patio / Garden**: "Active season Apr 1 – Aug 31" + Apply button.
- **Apparel / Women's / Men's / Accessories / Jewelry**: informational only — PO receipts not imported workflow caveat + the department's seasonal sales peaks.
- **Rugs**: points to the forthcoming Rugs Buying Guide (Ship 3) and notes on-hand/on-order is the wrong model for consignment.

All season windows are data-backed (CLAUDE.md rule 41); the hypotheses documented inline so future tuning has a baseline.

### Ship 3/4 watchlist

- **Rugs Buying Guide** (Ship 3) — planned page `/reports/rugs-buying-guide` with size/quality pivots + heatmap + trending + trip-prep export, with a pure helper under `lib/`. Not built: neither the page nor the helper exists in the source (checked 2026-11-20). Data from `ConsignmentItem` (size, quality, year, saleDate) — no schema change.
- **Arrival-cohort badge + weekly velocity sparkline** (Ship 4) — "received 45 days ago" chip per row + 12-week sparkline. Turns every row from a static number into a readable trend-with-context.
- **Cost backfill job** — nightly batch copying `li.cost` from the most recent sale of a SKU onto `Product.baseCost` so new sales inherit the known cost. Shrinks the retail/2 estimated-margin footprint without waiting for receive events.
- **Stockout tracking** (Ship 4 roadmap) — daily `InventoryDailySnapshot` cron enables "days out of stock in last 90" per product.
- **Configuration distribution report** (Ship 5) — under a frame-leaf, break down which fabric/grade/color combos actually sell. Guides "what should the next floor sample be."

## CSV exports neutralise formula cells

Exports neutralise formula cells (CSV injection, 2026-11-20). A cell whose text starts with `=`, `+`, `-`, `@`, tab or CR is run as a formula by Excel/Sheets/Numbers, and customer, product and note fields are user-entered. `neutraliseFormulaCell` in `app/src/lib/csv.ts` is the one function: it prefixes a single quote to such a string, except a string that is wholly a plain number (`-12.50`, `+3`), and never touches a number value. `csvCell`/`csvRow` (`app/src/lib/csvExport.ts`) and `rowsToCsv` (`app/src/lib/csv.ts`) both go through it, and `neutraliseRow` covers exporters that hand rows to json2csv or Papa. Covers here: the Traffic export (`pages/api/reports/traffic/export.ts`, now on `csvCell`), the oversold CSV (`lib/reports/oversold.ts`), the Pay-Period, Buyers and Wealth Insights downloads and the shared `ReportTable` export (`neutraliseRow` before `Papa.unparse`). `app/__tests__/fixtures/csv-producers.txt` lists every CSV-producing file under `app/src` and `app/__tests__/csvExportManifest.test.ts` fails when a producer is unlisted or bypasses a helper; a new export goes through a helper and into that manifest.

---

Last verified: 2026-12-29 (store days in the Tax Summary, Unmapped Payments, Open Orders and Open PO Gaps, against `taxSummary.ts`, `unmappedPayments.ts`, `openOrders.ts`, `poGaps.ts` and `routers/reports.ts`); 2026-12-28 (the Buyers Report's on order, dead-money cost, attention cards, CSV rows and item rows, against `buyersReport.ts`, `stockOnOrder.ts`, `buyersAttention.ts`, `buyersRollup.ts` and `frameRollup.ts`); 2026-12-15 (the weekly dashboard's department query, against `lib/reports/weeklyDashboardQuery.ts` and `api/dashboard/weekly.ts`); 2026-11-21 (Role Filtering's report-audience table, the designer self-lock, and the Buyers Report's key, against `PAGE_ACCESS`, `hubCards.ts`, `BUILT_IN_ROLES` and `routers/reports.ts`); 2026-10-02 (the report gate table and View cost notes: Inventory Health, PO Sell-Thru, the Buyers Report, Open PO Gaps); 2026-10-01 (the report gate table: Gross Margin, Sales Explorer, Top & Bottom Sellers); 2026-04-24 (Buyers Report Ship 2 — stock/special split, data-driven frame rollup, dept hint banner)
