# the POS Import Pipeline

Automated daily ingestion of the POS reports via Gmail API. Reports are emailed as CSV attachments, fetched by the orchestrator, parsed, and processed by domain-specific runner functions.

## Flow

```
the POS -> email CSV -> Gmail "Automations" label
  -> orchestrator fetches -> gmailReportRouter matches filename -> runner processes
  -> label moved to "Automations/Processed"
```

Manual alternative: upload CSV via `/admin/import/POS-automation.tsx`.

## Running on a schedule

A store switches this on and chooses when at Admin → Automations ("Daily POS import", off to start,
6 AM by default; `docs/domains/automations.md`). `lib/automations/jobs.ts` runs the active adapter.
`POST /api/automations/source-import` runs it by hand.

**Auth:** Uses `AUTO_IMPORT_API_KEY` from `app/.env.local` as a Bearer token. The endpoint also accepts NextAuth sessions for manual triggers from the admin UI.

**Monitoring:** Check Admin → Automations and `/admin/import/automated` for last run results.

## Report-to-Runner Map

| Filename Pattern                                           | Import Type     | Runner                    | Key Data                                                 |
| ---------------------------------------------------------- | --------------- | ------------------------- | -------------------------------------------------------- |
| `Prior_Day_Sales_Data_Export`                              | sales           | `runSalesImport`          | Orders, line items, returns                              |
| `Daily_Quote_Report`                                       | quotes          | `runQuotesImport`         | Open quotes                                              |
| `Customer_Deposits_Export`                                 | deposits        | `runDepositsImport`       | Customer deposits                                        |
| `<Org>_Stock_by_Item`                                      | stock           | `runStockByItemImport`    | Inventory positions                                      |
| `Inbound_Items`                                            | purchase-orders | `runPurchaseOrdersImport` | PO items with POR#                                       |
| `Prior_Day_POR_Export`                                     | purchase-orders | `runPurchaseOrdersImport` | PO items with POR#                                       |
| `Prior_Day_Payments_Export`                                | payments        | `runPaymentsImport`       | Payment transactions                                     |
| `Prior_Day_Invoice_Export`                                 | invoices        | `runInvoicesImport`       | Invoices (handles order rewrites)                        |
| `<Org>_Customers` OR `<Org>_Prior_Day_Customers`           | customers       | `runCustomerImport`       | Customer records                                         |
| `Prior_Day_Received_Items`                                 | received-items  | `runReceivedItemsImport`  | Goods in, creates ReceivingRecords                       |
| `<Org>_Inbound_Items` (prefix required)                    | inbound-items   | `runInboundItemsImport`   | Confirmed PO items with ESD                              |
| `Prior_Day_Temp_Items` OR `Prior_Day_Temp_Purchase_Orders` | temp-items      | `runTempItemsImport`      | Draft PO items                                           |
| `<Org>_Purchase_Order_Line_Export`                         | po-lines        | `runPOLineExportImport`   | PO line details                                          |
| `<Org>_Item_Export`                                        | products        | `runProductsImport`       | Daily product master (large daily file, Active=yes only) |

**`<Org>_` is configuration, not a constant.** The prefix comes from
`LEGACY_POS_REPORT_PREFIX`, which takes a comma-separated list because one
deployment normally uses more than one (a full name on some exports, an
initialism on others). Unset, the router matches the BARE report names only --
`Customers.csv`, `Stock_by_Item.csv` -- and refuses a look-alike such as
`Deleted_Customers.csv` rather than guessing it is the customer master.

**Route order matters.** `<Org>_Inbound_Items` is the one route that REQUIRES a
configured prefix, because a bare `Inbound_Items` is a different report with a
different runner. Unconfigured, the org route stands down and the bare route
keeps its meaning. See `src/lib/adapters/legacyPos/reportRouter.ts`.

**2026-05-20 renames** (owner-side the POS export config change):

- `<Org>_Customers` → `<Org>_Prior_Day_Customers` (scopes to prior-day-only data)
- `Prior_Day_Temp_Items` → `Prior_Day_Temp_Purchase_Orders` (clearer naming on the POS's side)

Router regexes (`gmailReportRouter.ts`) match both old and new names so a fallback to the legacy filename still routes correctly. Tests pin both forms.

## Rewrites -- what the payments really mean

the POS lets a store "rewrite" an existing order to correct line items, swap products, or adjust totals. The rewrite gets a suffix (`SO-10001` → `SO-10001 - A`, can go through `- B`, `- C`, `- D`). For each rewrite the POS also emits an **accounting return** with the store-coded return prefix (`SR-10001` (a store-coded return prefix)). The three orders form a chain.

**All three stay ACTIVE in our database.** Daily sales totals then match the POS:

- Base: +$base_total on its original date
- Return: −$base_total on its own date (nets the base in same-period reports)
- Rewrite: +$rewrite_total on its own date

### Tender vocabulary: `paymentType` and `method`

An imported payment carries both, derived from the same value.
`resolvePaymentMode()` decodes the POS's numeric mode into its own display
string, which lands verbatim in `Payment.paymentType`;
`resolvePaymentMethod()` translates that string into holt's bounded
`PaymentMethod` enum for `Payment.method`. Both live in
`lib/adapters/legacyPos/shared.ts`, because translating a source's vocabulary
into holt's is what a source adapter is for — a different POS brings a
different adapter and the same enum.

`method` used to be left NULL. On the restored dataset that meant essentially every
imported payment row had no bounded tender, so any query filtering on it returned
essentially nothing — and because the column is nullable, a naked `not:` filter
dropped everything too (rule 51).

A mode this adapter cannot classify leaves `method` NULL deliberately rather
than guessing. It stays visible in the Unmapped Payments report
(`/app/reports/unmapped-payments`), which is also where a `paymentType` with no
`SystemGLMapping` row shows up — a separate gap with the same symptom, money
missing from the journal.

The target values match `config/presets/legacy-pos-payment-modes.yaml`, where
they were reviewed, and a test asserts the two cannot drift.

The one place this goes wrong is **payments**. The POS's payment CSV includes a row on the rewrite with `paymentType = "Gift Card"` for the exact amount of the base's original card deposit, and **no `Gift Card Barcode` / `Gift Card Code` fields**. That row is the POS's export of an _internal credit-note transfer_ -- the base's deposit becoming a credit note on the return, then applied to the rewrite. We do not import credit notes as their own record; the transfer shows up only through the rewrite's "Gift Card" row.

**`runPaymentsImport` skips that phantom row.** Detection: `isRewriteOrder(orderno)` + `paymentType === "Gift Card"` + no gift-card barcode/code. Real POS gift-card redemptions always carry a barcode or code, so they are unaffected. The `phantomTransfersSkipped` counter on the result surfaces how many were skipped per import.

**Worked example** (illustrative amounts; the shape is from a 2026-04-22 investigation):

```
SO-10002          base, 2026-04-19, total $10,000.00
  Payment: Card  $5,000.00 (real deposit)
SR-20... (or similar)  accounting return, 2026-04-22, line items = -$10,000.00
  Payments: none (it's an accounting entry, not a refund)
SO-10002 - A      rewrite, 2026-04-22, total $9,500.00
  Payment CSV row:  Gift Card  $5,000.00  -- SKIPPED by runPaymentsImport

Customer balance over the chain:
  total_due  = 10000 + (-10000) + 9500 = $9,500.00
  total_paid = 5000 (only the real card; the phantom is skipped)
  balance    = $4,500.00  (owed by customer)
```

Daily sales by store (the order's store):

- 2026-04-19: +$10,000 (base contributes its full amount)
- 2026-04-22: −$10,000 (return) + $9,500 (rewrite) = −$500 delta on this date

This matches the POS's own "Sales by Store" report. **Don't try to `status = CANCELLED` your way out of a double-count symptom** -- CLAUDE.md rule 40 and the 2026-04-21 / 2026-04-23 failure log capture why.

**Historical cleanup.** Migration `20260423_uncancel_rewrite_bases` reverses the prior `20260421_cancel_rewrite_bases`, un-cancels the affected bases and returns, and deletes phantom Gift Card rows from rewrites in production. Post-deploy: click "Recalculate Levels" on the Customers page so cached `lifetimeSpend` and `customerLevel` reflect the restored orders.

### Same-day rewrites — the dropped-line edge case (post-failure 2026-05-12)

The "all three stay ACTIVE, daily sales reconcile naturally" rule is true for cross-day rewrites. **Same-day rewrites have a quirk**: when the customer modifies an order before close-of-business, the POS's accounting return only credits items the customer KEPT, not items they DROPPED. The dropped items dangle in the base as `lineItemStatus = ACTIVE` with no offset, and double-count daily sales.

**Worked example** (SO-10003, Store A, Customer A; illustrative amounts):

| Order                  | Lines                                                  | Net     |
| ---------------------- | ------------------------------------------------------ | ------- |
| `SO-10003` base        | 5 (cushion×3, sofa×1, delivery, lounges×2, delivery×1) | $5,000  |
| `SR-020001` return     | 3 (cushion×-3, sofa×-1, delivery×-1)                   | -$3,000 |
| `SO-10003 - A` rewrite | 3 (cushion×3, sofa×1, delivery×1)                      | $3,000  |

Naive sum: `5000 + (-3000) + 3000 = 5000`. Store A's total that day: $5,000 (base) + $100 (three cash sales) = **$5,100**.

the POS shows: rewrite only, $3,000 + $100 = **$3,100**.

The $2,000 delta = lounges + extra delivery (base lines 4 & 5). The POS never returned them.

**Fix** (`lib/adapters/legacyPos/sameDayRewriteCleanup.ts` + post-import sweep in `runSalesImport`):

After every sales import, find every rewrite whose `orderDate` matches its base's `orderDate`. For each such pair, **also look up the same-day accounting return** for the same customer. A return's order number is the sale's store code carrying the return marker — the `RETURN_STORE_SUFFIX` pattern in `lib/adapters/legacyPos/shared.ts`, which is where the store codes themselves live. Apply the combined heuristic below to decide which base lines to cancel.

**Combined heuristic** (recalibrated 2026-05-15 after the SO-10004 over-cancellation incident — single-axis lineNumber-only was too aggressive):

A base line is "dropped" iff **all three gates** agree:

1. `lineNumber > max(rewrite.lineNumber)` — positional check. Protects unchanged base lines that the POS left in place (e.g. SO-10004's duvet at line 1 / shams at line 2, where lines 1–2 are within the rewrite's footprint of 2).
2. No available return line matches `partNo` AND `orderedQuantity = -base.qty` — consumption-based. Each return claims one base line; subsequent base lines with the same partNo can't re-claim it. When a return match is found, the corresponding rewrite line for the same partNo is also consumed (the rewrite is the re-billing leg of the same credit cycle).
3. No available rewrite line matches `partNo` (after pairing in step 2). Catches price-adjustment rewrites without a refund cycle.

```text
Pure detection:
  findDroppedBaseLineIds({ baseLines, rewriteLines, returnLines })
    -> base line IDs that fail ALL three gates

Post-import wiring (per rewrite imported):
  1. Look up the rewrite + base (same orderDate)
  2. Look up the same-day return-prefixed return by prefix-swap
  3. Run findDroppedBaseLineIds against the triple
  4. updateMany cancel the resulting line IDs
```

**Two canonical shapes the test set must keep green:**

| Case                         | Pattern                                                                                      | Helper output                                                                         |
| ---------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| SO-10003 (drop)              | Customer dropped 2 lounge chairs + extra delivery. No returns for them. Rewrite has 3 lines. | Lines 4, 5 cancelled (beyond footprint + no return + paired rewrite already consumed) |
| SO-10004 (credit-cycle keep) | Customer kept 3 items via 3-way credit cycle + 2 unchanged base lines + 1 MRC sticky fee.    | Only MRC cancelled (lines 1–2 in footprint, lines 3–5 consume returns)                |

**Backfill**: migration `20260512_cancel_same_day_rewrite_dropped_lines` cancelled the historical dropped lines across every same-day pair. Daily reconciliation against the POS has matched on those historical days post-backfill, so those cancellations align with the POS's accounting view of the chain.

**Hotfix**: migration `20260515_restore_over_cancelled_lines` uncancels the four lines on SO-10004 that the 5/12 single-axis heuristic wrongly cancelled. The affected store-day total was restored to an exact POS match. Idempotent (second run = 0 rows).

**Return-lookup structural fix** (added 2026-05-22 after SO-10006, supersedes the broken `swapToReturnPrefix` lookup). The companion **50% safety guard** that originally shipped with this fix was **REMOVED later the same day** — it produced a dozen false-positive uncancellations at the exact 50% boundary (1-of-2 drops misclassified as price-tweaks). Migration `20260522d_recancel_wrongly_restored_drops` reversed those cases. Going forward, the operator flag `SalesOrder.skipSameDayRewriteCleanup` is the sole escape hatch for price-tweak shapes. See post-failure log 2026-05-22 (afternoon) for the full story. Root cause of SO-10006 + dozens of similar historical incidents: `cleanupOneRewriteChain` looked up the same-day accounting return by `swapToReturnPrefix(baseOrderno)` (e.g. `"SO-10006"` → `"SR-10006"`). The POS's accounting-return ordernos use an INDEPENDENT numeric sequence: SO-10003's return is `SR-020001`, SO-10006's is `SR-020002`, SO-10010's is `SR-020003`. The numbers don't mirror the base order's number. Audit query 2026-05-22: nearly all same-day rewrites have a matching same-day return when looked up by `(customerId, orderDate, prefix-pattern)`; the broken swap found almost none. The runner ran with `returnLines = []` in nearly all same-day rewrites, so gate 2 of `findDroppedBaseLineIds` was perpetually trivially satisfied and cancellation decisions fell back to position + rewrite-partNo alone. SO-10003 came out right by coincidence (dropped items were at high lineNumbers AND had partNos absent from the rewrite); SO-10006 didn't. Fix: (1) replace the orderno-swap lookup with `loadSameDayReturnLines({customerId, orderDate, prefix})` — proper join by customer and date with `orderno startsWith` the store's return prefix. (2) Add a 50%-safety guard: if the heuristic would cancel `>=50%` of the base's ACTIVE lines, log a warning and skip. SO-10003 (drop) cancels 2 of 5 (40%) → passes. SO-10006 (price-tweak) would cancel 2 of 4 (50%) → skipped. Backfill migration `20260522b_restore_over_cancelled_price_tweak_rewrites` runs the new heuristic against historical data, restoring the over-cancelled lines (a material amount) across a handful of historical days. True-drop SO-10003-shape cancellations are NOT touched (those lines stay cancelled).

**Operator override — `SalesOrder.skipSameDayRewriteCleanup`** is the SOLE escape hatch for the rare price-tweak rewrite shape after the 50% guard was removed (2026-05-22 afternoon). When TRUE on a base order, `cleanupOneRewriteChain` short-circuits entirely. The migration `20260522_skip_same_day_rewrite_cleanup_flag` adds the column and sets it TRUE on the incident's base order. Going-forward UI: a future admin button on the sales order page can flip the flag without SQL. For now, set the flag via migration on a per-incident basis when the heuristic over-cancels.

**Drop vs price-tweak — the canonical discriminator** (2026-05-22 audit): when investigating whether a same-day-rewrite cancellation is correct, the reliable signal is **unit-price equality on matched partNos**:

- **Drop case**: rewrite re-bills kept items at the SAME unit price as the base (just re-instating items after the customer credit-cycled them). Lines on the base that DON'T appear in the rewrite are genuine drops → cancel them.
  - Worked example: SO-10005 — base has SKU-A ($100) + SKU-B ($1,000). Rewrite has SKU-A ($100, identical unit price). The unmatched base line (SKU-B) is the dropped lounge chair → CANCEL.
  - Worked example: SO-10003 — 3 kept items on base, return, and rewrite at identical prices. Beyond-footprint base lines are dropped lounges → CANCEL.
- **Price-tweak case**: rewrite re-bills matched partNo at a DIFFERENT unit price than the base. Unmatched base lines are kept-unchanged → leave ACTIVE.
  - Worked example: SO-10006 — base SKU-C at $500.00, rewrite SKU-C at $500.01 (penny tweak). Other base lines are kept-unchanged. Operator flag preferred.
  - Worked example: SO-10007 — base $3,000, rewrite $2,500 (price adjustment of $500). Lines not in the rewrite stay active.

Audit SQL pattern (when investigating future same-day-rewrite incidents):

```sql
SELECT MAX(ABS(
  (bli."netPrice"/NULLIF(bli."orderedQuantity",0))
  - (rli."netPrice"/NULLIF(rli."orderedQuantity",0))
))::numeric(10,4) AS max_unit_price_delta
FROM "OrderLineItem" bli, "OrderLineItem" rli
WHERE bli."salesOrderId" = :base_id
  AND rli."salesOrderId" = :rewrite_id
  AND bli."partNo" = rli."partNo" AND bli."partNo" IS NOT NULL;
```

`delta = 0` → drop case (cancellation correct). `delta > 0` → price-tweak (set operator flag, leave lines active). `NULL` (no partNo overlap) → drop-and-swap (cancellation correct).

**Why this signal isn't in the runner's auto-cancellation logic**: the `findDroppedBaseLineIds` helper only sees partNo + qty + lineNumber today, not netPrice. Adding it is a future enhancement (Slice 6.14 maybe); for now the heuristic does the right thing on drops (which is the vast majority of cases) and the operator flag handles price-tweaks. Per CLAUDE.md rule 41's threshold-boundary expansion: when introducing the unit-price discriminator to the helper, audit the existing historical same-day-rewrite cancellations and verify the new logic agrees with each one before shipping.

**Known small gap** (documented, accepted): "sticky fee" partNos like MRC that the POS keeps active on base orders without any return/rewrite signal still get cancelled by the positional gate when they happen to land beyond the rewrite's footprint. A small fee per occurrence. Surfaces immediately via daily reconciliation. A future config-driven `NEVER_CANCEL` partNo list could close this.

**Cross-day rewrites are unaffected.** The base + rewrite must share `orderDate` to qualify; the existing return-nets-the-rewrite invariant still holds for cross-day chains.

**Reactivation-guard gap — dropped lines missing `cancelReason` (found + fixed 2026-07-24).** Found while writing the real-DB integration test for this section (below) — no pre-existing post-failure-log entry, so it's recorded here directly rather than under a separate incident date.

`cleanupOneRewriteChain` cancelled dropped base lines via a bare `updateMany({ data: { lineItemStatus: "CANCELLED" } })` — it never set `cancelReason`. The separate reactivation guard (`runners.ts`, per-row reconcile loop) treats ANY `CANCELLED` line with a NULL `cancelReason` as "orphan-cancelled" (a line that fell off a shrunk CSV and should come back if the CSV grows again — see the section above) and reactivates it to `ACTIVE` the moment the CSV re-supplies that `lineNumber`. The guard has no way to tell a same-day-rewrite drop apart from a genuine orphan when both look identical in the DB: `CANCELLED` + `cancelReason IS NULL`.

Consequence: `cancelSameDayRewriteDroppedLines` only re-examines orders whose orderno is a REWRITE _and is present in the current import batch_ (`importedOrdernos.filter(isRewriteOrder)`). Re-importing a base order WITHOUT its paired rewrite in the same batch — a manual single-day re-upload via `/admin/import/POS-automation.tsx`, or any path matching the "Rewrite-truncated CSVs" quirk below — silently reactivated the previously-dropped lines. No error, no counter change, no signal anywhere in the result. This directly re-introduces the double-count the cleanup exists to prevent, and corrupts the totals `scripts/parallel-run-compare.cjs` diffs against the POS — the same zero-drift comparison this whole subsystem's cutover criterion rests on.

**Fix**: `cleanupOneRewriteChain` now stamps `cancelReason = SAME_DAY_REWRITE_DROP_CANCEL_REASON` (exported constant, `lib/adapters/legacyPos/shared.ts`) on every line it drops, so the reactivation guard reads it exactly like a deliberate user-cancel and never flips it back. The orphan-cleanup site (this section, above) and the quotes-reconciliation orphan-cleanup (`runQuotesImport`) were audited in the same pass and deliberately left `cancelReason`-less — both are the genuine orphan case the reactivation guard is designed for, and stamping a reason there would permanently block a legitimate reactivation instead.

**Historical data is NOT backfilled.** Every currently-CANCELLED line in production has `cancelReason = NULL` — including historical rewrite-drops from before this fix — so they remain exposed to this reactivation gap until the next time their chain goes through `cleanupOneRewriteChain` again (which re-cancels them correctly, now with the reason stamped). No blind migration was written: there is no reliable after-the-fact signal to distinguish a historical rewrite-drop from a genuine orphan-cancel among the NULL-reason `CANCELLED` rows, and wrongly stamping a genuine orphan would permanently prevent a legitimate future reactivation — a worse failure mode than the narrow window this fix closes going forward. If this exposure needs closing sooner than the next natural re-import, a manual audit query joining `CANCELLED` lines against their chain's rewrite/return siblings (same shape as the "Audit SQL pattern" above) could identify high-confidence candidates, but that is a future exercise, not shipped here.

**Tripwires**:

- `__tests__/sameDayRewriteCleanup.test.ts` — 13 A-grade tests pinning both canonical shapes plus paired consumption, return-only, rewrite-only, lineNumber footprint, null-partNo conservative path
- `__tests__/legacyPosImportRunners.regression.test.ts` — `findDroppedBaseLineIds` must be imported into the runner; `cancelSameDayRewriteDroppedLines` must exist + be called; the base lookup must include both `orderno` AND `orderDate`
- `__tests__/integration/runSalesImport.integration.test.ts` (real-DB, shipped 2026-07-24) — exercises `runSalesImport` end-to-end against a fixture CSV of the base + rewrite + the return-prefix triple: grouping, upsert, orphan-freeze, and the post-import `cancelSameDayRewriteDroppedLines` sweep, cross-checked against `findDroppedBaseLineIds`'s own output. Includes the regression test for the reactivation-guard gap above: cancels the triple, then re-imports the base alone (no rewrite in the batch) and asserts the dropped lines stay `CANCELLED` with `cancelReason = SAME_DAY_REWRITE_DROP_CANCEL_REASON`.

## Quote line-item reconciliation

`runQuotesImport` reconciles line items on every re-import, **including** when the order already exists in our DB. For each CSV row at index `i`:

- `lineNumber = i + 1`
- If an `OrderLineItem` already exists at that `lineNumber` for the order: **update** its fields
- Else: **create** a new `OrderLineItem`
- Any existing `OrderLineItem` whose `lineNumber > orderLines.length` is marked `lineItemStatus = "CANCELLED"` (orphan cleanup, mirrors `runSalesImport`)

This is what makes line-item edits in the POS -- adding rows, removing rows, changing prices/quantities -- actually flow through. The runner had an early-exit bug from 2026-03-26 to 2026-04-28 that updated only `quoteCode`/`quoteDate` and skipped the line-item loop entirely; a promoted quote was the surfacing report (failure log 2026-04-28). Tripwire test in `__tests__/legacyPosImportRunners.regression.test.ts` + the `buildQuoteLineData` helper tests in `__tests__/legacyPosImportRunners.quotesReconcile.test.ts` and the real-DB `__tests__/integration/runQuotesImport.integration.test.ts` guard against the regression.

Quote CSVs do NOT carry barcode / POR / VAT / productId -- those only land on a line once the quote becomes a sale and `runSalesImport` populates them. So the field set in `buildLineData()` is intentionally narrower than the sales runner's. Manually-relinked `productId` on an existing line is preserved across re-imports because Prisma treats `undefined` as "skip" in update payloads.

## Buyer-draft auto-link (Slice 5, 2026-05-12)

`runStockByItemImport` runs a post-import sweep that closes the buyer-drafts loop:

- For each EXPORTED `BuyerDraftItem` with `fulfilledProductId IS NULL` AND non-empty `barcode`
- Look up `Upc.upc = draft.barcode` (one Product can have multiple UPCs — consignment rugs especially)
- If a matching Product is found: set `fulfilledProductId`, stamp `fulfilledAt = now`, flip status to FULFILLED
- Result's `buyerDraftsAutoLinked` counter reports how many drafts were linked

Pure planning helper `lib/buyerDraftAutoLink.ts:planAutoLinks` separates the matching logic from the I/O. 9 A-grade tests in `__tests__/buyerDraftAutoLink.test.ts`. See `docs/domains/buyer-drafts.md` "Slice 5 — Auto-link via Stock-by-Item" for the broader context.

The sweep runs OUTSIDE the per-batch transaction — idempotent, and a single failure shouldn't roll back the stock import.

## the POS CSV Quirks

- **A POS date is a day, not a time (2026-12-28).** The sales and quote reports give an order's
  `Orderdate` with no time. Read as a `Date` it was 00:00 UTC, the evening before in a store west
  of UTC, so every report that buckets by `AppSettings.timezone` put an imported sale on the
  previous day (all 49,769 orders in a restored deployment sat on midnight UTC). The sales and
  quote runners now store `posDay(cell, timeZone)` (`lib/adapters/legacyPos/shared.ts`): the
  instant that day began in the store's zone, read once per run from `getBusinessTimeZone()`.
  Migration `20261228120000_imported_order_days_in_store_time` moved the orders already imported
  (`orderDate` and `quoteDate`, no `createdBy`, exactly on midnight UTC), each from the day it
  held; `importedOrderDaysMigration.integration.test.ts` runs its SQL.
  The other POS dates followed (2026-12-29): a PO's `Podate` (the purchase order, received items,
  inbound and temp items runners), a receipt's `Receiveddate`, a payment's `Payment Date` and an
  invoice's `Invoice Date` are stored with `posDay` too. A PO's `Expecteddate` holds only a day, as
  Holt's own PO screens store one, so it is that day at UTC midnight (`posCalendarDay`). A receipt
  is named for its day (`RCV-<por>-<yyyymmdd>`, from `posDayKey`, never from the stored instant),
  so a re-import finds the same one in a store east of UTC. A consignment batch made from an
  imported PO holds the PO's day at UTC midnight (`consignmentBatchDay`, `lib/consignment.ts`).
  Migration `20261229120000_imported_po_receipt_payment_invoice_days` moved the rows already
  stored: in those four columns a row made in Holt holds the moment it happened, so a value exactly
  on midnight UTC is a day. `importedPoReceiptPaymentInvoiceDaysMigration.integration.test.ts`
  runs its SQL, and `posDaysImport.integration.test.ts` runs the runners.
- **No order statuses.** the POS does not export order status. Statuses are derived by `deriveSalesOrderStatus()`. See `docs/domains/sales-orders.md`.
- **`@` means empty.** `safeString()` returns undefined for the `@` character, which the POS uses as a placeholder.
- **Column name inconsistency.** Same field appears as `Orderno`/`orderno`, `Barcode No`/`barcode_no`, `Part No`/`part_no` across reports. All runners check both cases.
- **Payment modes are decimals.** `"12.00"` not `"12"`. `resolvePaymentMode` strips trailing `.0+`.
- **Daily exports only show active data.** Completed POs, old sales, and closed orders drop off the exports. Historical data requires one-time manual imports.
- **Multiline CSV fields.** Product descriptions in `grove_purchaseinvoicelines` wrap across multiple lines. Standard CSV parsers handle this but grep/awk do not.
- **BATCH_SIZE = 50.** Sales import processes 50 orders per transaction to avoid timeout.
- **Invoice Memo references base order.** Invoice Memo field contains the base order number (e.g., `SO-10008`), not the rewrite suffix (`SO-10008 - A`). The invoice import tries rewrite suffixes `- D` through `- A` before falling back to the base order number.
- **Return-prefix returns.** `isReturnOrder()` now detects orders carrying a configured return prefix (`LEGACY_POS_RETURN_PREFIXES`) as returns in addition to A-suffix store codes.
- **Auto-create products from imports.** the POS does not export a daily product file, but `findProduct()` in `importHelpers.ts` accepts `{ autoCreate: true }` to create a minimal Product record when a part number is not found. Applied to 5 runners: sales, PO import, received items, inbound items, PO line export. The auto-created product uses part number, name, vendor, and cost from the CSV row.
- **Supplier names resolve through earlier names — since 2026-11-02 (GAP-22).** Every runner that turns the file's `Supplier` into a vendor (PO import, received items, inbound items, stock by item, products) builds its map with `vendorNameIndex` and makes a missing vendor with `findOrCreateInIndex` (`lib/vendors/vendorByName.ts`), so a vendor merged into another is found under its old spelling instead of being made again. The PO and received-items imports used to decide a consignment PO by matching the supplier's NAME against the consignors' names; they now compare the vendor id with `getConsignmentVendorIds` (`lib/consignmentVendor.ts`). `ensureUnknownVendorId` checks its cached id with one primary-key read before each use and re-resolves it when a merge (in any app process) deleted the row. Runbook: `docs/domains/vendors/common.md` "Merging Duplicate Vendors".
- **Stock by item never adds to an item that isn't stocked — since 2026-11-02 (GAP-21).** For an item whose category has Track Inventory off, `applyImportSync` (`lib/inventory/importSync.ts`) takes a place down to what the file says but never up: a place the file would add to is left as it is, counted in `notStocked` and reported in the run's message ("N places not added to: their item's category doesn't track inventory"). A category the import itself creates tracks inventory. Runbook: `docs/domains/inventory.md` "What isn't stocked".
- **Customer ZIP+4 codes.** the POS customer addresses include ZIP+4 format (e.g., `12345-6789`). Any code matching ZIPs to delivery zones must strip to 5 digits first. The orders-by-zone API already does this.
- **Payment.status is always NULL.** All Payment records imported from the POS have `status = NULL`. Queries using `status != 'VOIDED'` exclude all records because Postgres NULL comparison returns unknown. Use `OR: [{ status: null }, { status: { not: "VOIDED" } }]`.
- **Staff-email customer merging — fixed 2026-05-05.** Salespeople sometimes typed their own email when entering customers in the POS, and `findOrCreateCustomer`'s email-match clustered every later customer with that email into the FIRST record. Over a hundred customers across a couple dozen records affected at audit time. `isUntrustedMergeEmail(email)` now blocks any company-domain email (configured via the `COMPANY_EMAIL_DOMAIN` env var) from matching at import time. Recovery tool at `/admin/tools/customer-unmerge` un-merges existing damage by uploading the customer CSV and repointing per external id. See `docs/domains/customer-intelligence.md` "Customer-Merge Gotcha" for full details.
- **Email-collision pre-flight on customer create — fixed 2026-05-07** (Phase 0.6.3). `findOrCreateCustomer`'s create branch now does a pre-flight `findUnique({ where: { email } })` before `prisma.customer.create()`. If the email is already on another Customer row (e.g. a real shared email between two unrelated parties — name match check above already rejected the merge), the new customer is created with `email = NULL` instead of crashing the order with a `Unique constraint failed` error. Operator can reconcile via the merge-customers admin tool. The marketing-donation-incident comment block described this protection but the actual `findUnique` call was missing — Phase 0.6.3 integration tests caught the gap.
- **Daily Quote Report has UNIT prices, not line totals** (2026-05-07 incident). The `Sellingprice Exvat` column in the Daily Quote Report is the per-unit price. The `netprice` column in the Daily Sales Report is the line total (unit × qty). Same the POS, two reports, different conventions. Before the fix, `runQuotesImport`'s `reconcileExistingQuoteOrder` overwrote `OrderLineItem.netPrice` with `Sellingprice Exvat`, treating it as a line total — which silently broke every multi-qty line on every promoted order that re-appeared in the quote CSV. The fix: skip reconciliation entirely for non-QUOTE-status orders. **The vatAmount column survived all of this damage** (the POS calculates it at sale time and the runner doesn't touch it), so `vatAmount = netPrice × vatRate` is the canonical recovery path for any historic line that got corrupted — see the 2026-05-07 netPrice-correction migration for the worked example, and CLAUDE.md rule 13 for the general principle ("restoration migrations derive target values from a column the corruption didn't touch").
- **Customer-stub name late-hydration — fixed 2026-05-16.** `findOrCreateCustomer` creates a placeholder Customer row when a sales CSV provides a `Cuscode` but no `Customer` (name) value — the comment block at line 132 explains why ("placeholder-create unblocks the sales→customer-import race"). The original implementation only late-updated `phone` when an existing stub got a new value; `firstName` / `lastName` stayed NULL forever, leaving dozens of anonymous Customer rows accumulated in prod as of 2026-05-16. The fix adds a mirror branch right after the phone update: when an existing customer has NULL firstName/lastName AND the incoming CSV provides a `customerName`, fill in the NULL halves only (never overwrite an existing name). Self-heals through both the sales-import path AND the `runCustomerImport` path (both call `findOrCreateCustomer`). The historical stubs catch up automatically on the next nightly customer-import once the cuscode reappears.
- **Rewrite-truncated CSVs** (2026-05-05, the rewrite-cleanup incident's second hit). Once the POS creates a rewrite (`<orderno> - A`), the daily CSV permanently exports only the lines that "stayed" on the base — items that "moved" to the rewrite no longer appear in the base's section. Our `runSalesImport` orphan-cleanup interpreted "DB has N lines, CSV has fewer" as line removals and silently re-cancelled them on every run. Fix (the rewrite-freeze exception): orphan-cleanup is now SKIPPED when a sibling rewrite exists. See `docs/domains/sales-orders.md` "Orphan Line Cleanup" for the freeze rule.

## Key Files

- `lib/adapters/legacyPos/gmailClient.ts` -- Gmail API client
- `lib/adapters/legacyPos/reportRouter.ts` -- filename-to-runner dispatch
- `lib/adapters/legacyPos/runners.ts` -- all runner functions (~2000 lines)
- `lib/importHelpers.ts` -- pure utility functions (safeString, safeFloat, deriveSalesOrderStatus, etc.)
- `pages/api/automations/source-import.ts` -- resolves the active source adapter (docs/domains/source-adapters.md)

## Verification Checklist

- [ ] `npm test -- importHelpers` passes
- [ ] New report types added to both `gmailReportRouter.ts` REPORT_ROUTES and this runbook table
- [ ] New import endpoints have corresponding UI buttons
- [ ] Import transactions use `TX_TIMEOUT.LONG` for large datasets
- [ ] Runner handles both capitalized and lowercase CSV column names
- [ ] Runner is idempotent -- safe to process the same CSV twice

## Test Coverage

Covered: `safeString`, `safeFloat`, `safeDate`, `deriveSalesOrderStatus`, `isReturnOrder`, `derivePOStatus`, `posDayKey`, `posDay`, `posCalendarDay`

Gaps: `findProduct()` and its `autoCreate` behavior have no tests.

---

Last verified: 2026-04-09 | Cron automation confirmed working, invoice rewrite matching added
