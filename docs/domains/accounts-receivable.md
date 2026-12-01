# Accounts Receivable — design (ready-to-build)

The authoritative AR model for Holt. Supersedes the ad-hoc parts of Risk 3.
Goal: books that **reconcile to the GL**, support **both balance-forward and
open-item** AR without a hard mode switch, and never drift.

## Three layers (no new "AR balance" table — we already have them)

1. **GL control account** — `JournalEntry` / `JournalEntryLine` with an
   "Accounts Receivable" account. Total AR lives here.
2. **AR subledger (per customer)** — `CustomerLedgerEntry` (SALE / PAYMENT /
   REFUND) + cached `Customer.openArBalance`. This *is* the AR table; we finish
   wiring it.
3. **Open-item layer (per invoice, optional)** — NEW `PaymentApplication`
   allocating payments to specific invoices. Present only when a workflow needs
   invoice-level tracking; absent = balance-forward.

## Recognition triggers (accrual-correct)

- **AR debit** (SALE entry → subledger + GL): posted **when the invoice is
  issued / the order is fulfilled — NOT on a quote/draft order.** Amount = invoice
  total. You owe nothing until invoiced. Tie the entry to `invoiceId`.
- **AR credit** (PAYMENT entry): on payment received (incl. the Stripe/portal
  paths — Risk 1). REFUND mirrors.

**Not so for sales orders (owner, 2026-11-13; built 2026-11-30).** An order is
owed on the customer's account from the moment a quote becomes one, so its
`SALE` goes on the subledger then, and follows the order as it changes
(`lib/sales/orderLedger.ts`; `sales-orders.md`, "An order on its customer's
account"). The GL is not touched at that point: revenue and tax are recognised
at delivery, and money taken before then is a liability
(`revenue-recognition.md`). The sales journal debits AR for what is still owing
only when it recognises the order (`lib/journalEntry.ts`, the `arDebits` leg).
So for sales orders the subledger says what customers owe from the moment an
order is an order, and the AR control account says it only once the order is
delivered: between the two, the subledger is ahead by what is owed on orders
not yet delivered. The two bullets above still describe an authored invoice,
which posts both at issue.

## Open-item layer (the "in some cases" part)

New model:

```prisma
model PaymentApplication {
  id             Int      @id @default(autoincrement())
  organizationId Int
  paymentId      Int
  invoiceId      Int
  amountApplied  Decimal
  created        DateTime  @default(now())
  createdBy      String?
  // back-relations on Payment, Invoice, Organization
  @@index([invoiceId])
  @@index([paymentId])
}
```

Derived, never stored-and-trusted-alone:

- `Invoice.openBalance = invoice.total - SUM(applications.amountApplied) (- credits/refunds applied)`
- `Payment.unappliedAmount = payment.amount - SUM(applications.amountApplied)` → this is **on-account credit**.
- A payment may split across many invoices; an invoice may take many applications.

Both styles fall out of the same model:

- **Open-item:** create `PaymentApplication` rows → per-invoice open balance,
  per-invoice aging, statements, partial payments. (services / B2B terms.)
- **Balance-forward:** take the payment, create no applications → it's on-account,
  reduces the customer's overall balance. (retail deposits / counter.)

No per-tenant `arMode` flag needed — applying (or not) *is* the choice, per
payment. A tenant that never applies is balance-forward by behavior.

## Reconciliation invariants (the real "books are correct" guarantees)

1. **Per JE:** `SUM(debit) == SUM(credit)` — enforced at create + DB constraint (Risk 2).
2. **Subledger ↔ GL:** `SUM(Customer.openArBalance) == GL AR control-account balance`.
   This is the gold-standard tie-out we don't have yet. Add to the daily recon cron.
   Since 2026-11-30 the subledger also carries each sales order from the moment
   it is an order, which the GL shows as receivable only at delivery
   (Recognition triggers, above). A tie-out has to allow for that: what is owed
   on orders not yet delivered is on the subledger and not in the control
   account.
3. **Open-item ↔ balance-forward:** `SUM(invoice.openBalance) - SUM(payment.unappliedAmount) == customer.openArBalance == computeSourceBalance`.
4. Existing: subledger ↔ source (orders/payments), already reconciled.

## Aging + statements (what open-item unlocks)

- **Aging:** bucket each invoice's `openBalance` by `now - dueDate` (0-30 / 31-60 /
  61-90 / 90+). Balance-forward customers age on the customer balance instead.
- **Statement:** per customer — open invoices, their applications, on-account
  credits, running balance. Drives the portal + dunning later.
- **Today's aging report:** Balance Due Aging (`/app/reports/balance-aging`,
  tRPC `reports.balanceAging`) buckets unpaid balances on open orders by age.
  Page and procedure gate on "View financial reports" (`reporting.financial`),
  held by default only by the Administrator and the Owner; it was an ADMIN-only
  role list until 2026-11-21. An order is listed when it owes at least a cent
  (and more than the floor, when one is given), compared in whole cents. Until
  2026-11-28 it listed any order whose float balance came out above zero, so an
  order paid to the cent could be listed as owing $0: the sums are floats, and
  stored money can carry a fraction of a cent of its own (ROADMAP, "Money in
  DECIMAL columns"). A seeded full-scale database showed 166 orders where 154
  owed anything. Tested in `balanceAging.integration.test.ts` (the last two
  cases; both fail on the old comparison).

## Build order (each its own careful, real-DB-tested change — money code)

1. **Risk 1** — Stripe/portal payment → `appendEntry` (PAYMENT) in one tx. (gating)
2. **Risk 2** — assert balance at JE create + DB CHECK/trigger. (gating)
3. **Risk 3 (refined)** — post SALE entry on invoice issuance; add the
   **subledger ↔ GL** tie-out to the recon cron.
4. **Open-item** — `PaymentApplication` model + migration; invoice `openBalance`
   / payment `unappliedAmount` helpers (pure, A-grade tested); apply/unapply API +
   UI; per-invoice aging + statement; invariant #3 in recon.
5. **Risk 4** — align the ≤$1 snap (trace callers first).

## Real-world flows it must handle

These drive the model; getting them right is also a concrete reason a retailer
would adopt Holt over a tool that fudges them.

1. **50% deposit on a special order.** A deposit on an UNDELIVERED order is a
   **liability (Customer Deposits / unearned revenue)**, NOT a payment against AR
   — `Debit Cash / Credit Customer Deposits`. It becomes revenue + touches AR only
   on delivery. (Netting a deposit against the order total is the common wrong
   shortcut.)
2. **Partial deliveries.** Recognize revenue + AR **per delivery** — one order →
   multiple invoices (progress invoices). Each delivery: `Debit AR / Credit
   Revenue` for the delivered portion, and apply part of the deposit
   (`Debit Customer Deposits / Credit AR`).
3. **Partial payments.** `PaymentApplication` applies a payment/deposit across
   invoices/lines in partial amounts; remainder open or on-account.
4. **Invoice several items, customer disputes one, pays the rest.** Line-level
   **credit memo / adjustment**: disputed line credited or held in-dispute;
   payment applies to the undisputed lines; disputed amount tracked until resolved
   (credit / re-invoice / write-off).

### Model additions these force

- **Customer Deposits (liability)** — deposit at order time; applied to invoices
  on delivery. Distinct GL liability account; NOT negative AR. (operationally:
  a Payment flagged as deposit/unearned, tied to the order, applied on delivery.)
- **Progress / partial-delivery invoicing** — an order issues multiple invoices
  as items deliver; AR recognized per invoice.
- **Credit memo / adjustment** — line-level credit for disputes/short-pays
  (adjacent to the existing Return/refund path).

### Build slices (worst-first)

1. Open-item `PaymentApplication` + per-invoice open balance & aging (#3, most of #4).
2. Customer Deposits as a liability + apply-on-delivery (#1 properly).
3. Progress / partial-delivery invoicing (#2).
4. Credit memos / dispute handling (#4 fully).

Note: "operationally useful" (track deposits/balances) vs "accounting-correct"
(deposits as liability, per-delivery recognition) is a real choice — for a
"worthy" product that an accountant/auditor trusts, do the accounting-correct
version. Owner decides how far per slice.

## Non-negotiables (CLAUDE rules apply — this is money code)

- Reproduce-first, trace every caller before touching `paymentService` /
  `customerLedger`, real-DB integration tests proving each invariant.
- `Decimal` end-to-end; never float arithmetic on money.
- After any change touching money: re-assert the books reconcile.

## Invoice authoring (shipped 2026-06-10 — Ledger Risk 3 closed)

The composer flow (`/app/sales/invoices`, feature flag `billing`, "Bill
customers directly") creates standalone invoices: `Invoice.organizationId` set,
`customerId` + `total` + freeform `InvoiceLineItem` rows (`orderLineItemId`
NULL, `description`/`quantity`/`unitPrice`/`amount` set — `amount` is the
LINE TOTAL like `OrderLineItem.netPrice`). Imported/legacy invoices keep
`organizationId` NULL and are refused by every authoring mutation.

Lifecycle (all in `lib/billing/invoiceService.ts`, pure math in
`lib/billing/invoiceAuthoring.ts`):

- **Issue** (DRAFT → ISSUED): one transaction posts the `AR_SALE` journal
  `ARI-<invoiceNo>` (debit AR control, credit revenue + tax), appends a
  `SALE` ledger entry (+total), stamps `issuedAt`. Refuses with an
  instructive error when GL mappings are missing — configure
  `AR_TRANSACTIONS` / "Accounts Receivable" + "Invoice Sales" (+ "Sales
  Tax", falls back to `POS_TRANSACTIONS`/"Sales Tax") in Admin → Setup →
  Accounting.
- **Payment** (manual or Stripe): COMPLETED customer-linked `Payment` (no
  sales order) + `PaymentApplication` for the same amount + `AR_PAYMENT`
  journal `ARP-<invoiceNo>-<paymentId>` (debit cash-side GL from the
  `POS_PAYMENTS` mapping for the method, credit AR control) + `PAYMENT`
  ledger entry. PAID flips when the open balance reaches zero (half-cent
  tolerance). Stripe path: `createInvoicePaymentLink` makes a checkout
  session + PENDING payment through `paymentService.startHostedCheckout`,
  which refuses while a checkout on the invoice is still open (see
  `docs/domains/pos.md`; staff replace it from "Copy Payment Link" after a
  confirm, and a replaced session paid anyway raises an ops alert, never a
  posting); the webhook runs `completePayment`, which in ONE transaction
  sets the payment COMPLETED, posts the `PAYMENT` ledger entry, and calls
  `applyInvoiceCardPayment` (application capped at the open balance +
  journal for the full amount + PAID). A failure there (no
  `POS_PAYMENTS`/"Card" mapping, or webhook metadata naming another invoice)
  writes nothing and leaves the payment PENDING, marked
  `processorConfirmedAt` so neither the stale sweep, a void nor a forced new
  link ends it; the processor's retry posts it whole once what stopped it is
  fixed. After the processor's retry window (`PROCESSOR_RETRY_WINDOW_MS`,
  three days) the sweep fails it with an alert to record the money by hand,
  and the invoice can take a new link (`pos.md`). A metadata mismatch fails
  every retry the same way, and ends the same way. Until 2026-11-13 the application ran in a
  second transaction after the ledger entry committed, and a retry never came
  back for it. A card checkout that lands on an invoice already paid or voided
  applies nothing but still posts its `ARP-` journal for the whole amount
  (the money is on the customer's account as an overpayment). A repeat delivery writes nothing (`completePayment` moves the row
  only from PENDING); the unique journal number and existing-application
  check stay as a second guard.
- **Void**: only with zero applications. ISSUED voids post the reversing
  journal `ARV-<invoiceNo>` + an `ADJUSTMENT_CREDIT` ledger entry.
- **Every writer locks the invoice's row first** (`lockInvoice`,
  `SELECT … FOR UPDATE`): `updateDraftInvoice`, `deleteDraftInvoice`,
  `issueInvoice`, `voidInvoice`, `recordInvoicePayment` and
  `applyInvoiceCardPayment`. Each then reads status and applications under
  the lock, so of two landing together the second decides on what the first
  committed. Without it (ledger audit 2026-11-11): two payments of the whole
  balance both applied, a card payment and a recorded one both applied in
  full, a void and a payment each missed the other (VOID with a payment, or
  PAID with the void's reversal posted), and a draft's delete removed an
  invoice an issue had just posted, leaving its `SALE` row and `ARI-`
  journal. Lock order is invoice, then customer (`completePayment` applies
  the invoice before its ledger entry for that reason).

Double-posting guards: `generateSalesJournal` SKIPS payments with
`salesOrderId NULL` that are bound to an invoice (`invoiceId`) or applied to
one (the invoice flow posted their journal). By the binding since
2026-11-13: it used to skip only payments with an application, and booked a
card payment that applied nothing a second time
(`paymentRaces.integration.test.ts`);
tripwire in `__tests__/invoiceAuthoring.test.ts`. The AR drift check folds
`computeStandaloneInvoiceSource` (ISSUED/PAID totals minus applications)
into the source side so billed customers tie out —
`customerArDriftRunner.ts` hydrates authored invoices per candidate.

Surfaces: tRPC `billing.*` router (feature-gated), pages
under `/app/sales/invoices` (list / composer / detail), PDF at
`GET /api/billing/invoices/[id]/pdf`, email template `invoiceIssuedEmail`
through the durable queue (optionally embedding a Stripe pay link).

**Who may bill (2026-11-21).** The pages, every `billing.*` procedure, the PDF
route and the client-hub link (`clientPortal.generateLink`, client-portal.md)
take one key, "Bill customers directly" (`accounting.invoice`). It is on for
the Owner, Administrator and Manager, the audience of the role lists it
replaced (`BILLING_ROLES`, `PORTAL_ROLES` and the pages' MANAGER/ADMIN lists).
View accounting does not open invoices: the PDF route was on it, which let a
General Manager download a PDF from screens it could not open. General Manager
holds no invoice key by default. Pinned by
`__tests__/accountingBillingGates.test.ts` and, against a real database,
`billingRouter.integration.test.ts`.

Real-DB proof: `__tests__/integration/invoiceLifecycle.integration.test.ts`
(issue → balanced journal + ledger; partial + closing payments; drift
tie-out; void reversal; missing-mapping guards) and
`paymentRaces.integration.test.ts` (each race above, run by holding the
customer's row until both requests are queued; a card checkout with no
"Card" mapping posts nothing, then posts once on the retry).

**Store credit pays an invoice too (GAP-26).** `STORE_CREDIT` is one of
`INVOICE_PAYMENT_METHODS`, offered on "Record payment" when the invoice's customer has
some. It's an ordinary `recordInvoicePayment`, plus `spendStoreCreditOnInvoice`
(`lib/customerCredit.ts`) in the same transaction, so credit that isn't there writes
nothing. The journal debits whatever "Store Credit" maps to under POS Payments, the
liability, not cash, and with no mapping it's refused. The credit row carries the
invoice's number and the payment, and no order, since an invoice needn't have one. As
with every invoice payment, there's no refund path yet (below).

Still open (AR slices 2-4): customer deposits as liability, progress
invoicing, credit memos / refunds of invoice payments.
