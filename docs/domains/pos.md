# POS — Counter Sales, Tills, Registers, Payments

Counter-sales workflow: register check-in, customer/cart build, payment recording, till open/close, gift cards, refunds.

This runbook covers the **ERP-native** POS path. Orders imported from the legacy POS flow through `docs/domains/import-pipeline.md` and `docs/domains/sales-orders.md` instead. The two paths share `SalesOrder` + `Payment` + `OrderLineItem` storage but use disjoint UI surfaces.

## Components

| Area                         | UI                                                                                                      | API                                                                                                                                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cart + checkout              | `app/(dashboard)/app/sales/pos/PosView.tsx`                                                             | `pages/api/sales/orders/create-from-cart.ts` (order), then `pages/api/sales/orders/[id]/payments.ts` (tender)                                                                                                   |
| Till open/close              | `app/(dashboard)/app/sales/till/TillView.tsx`, `app/(dashboard)/app/sales/till/[id]/TillDetailView.tsx` | `pages/api/registers/[id]/tills/open.ts`, `pages/api/tills/[id]/close.ts`, `pages/api/tills/[id]/reconcile.ts`, `pages/api/tills/index.ts` (list), `pages/api/tills/[id].ts`, `pages/api/tills/[id]/summary.ts` |
| Register list / select       | (POS page header, and **Change register** on the payment screen)                                        | `pages/api/registers/index.ts`, `pages/api/registers/[id].ts`, `pages/api/registers/[id]/unblock.ts`                                                                                                            |
| Sale and gift card lookup    | `app/(dashboard)/app/sales/pos/RegisterLookup.tsx`                                                      | `pages/api/sales/orders/index.ts` (`sales.read`), `pages/api/gift-cards/lookup.ts` (`pos.operate`); see "The register a payment is taken at, and the register's lookup"                                         |
| Gift card on a sale          | `app/(dashboard)/app/sales/pos/PosView.tsx` (a `GC` scan)                                               | `create-from-cart.ts` (a `GIFT_CARD` line), issued by `lib/sales/giftCardLines.ts` with the payment that pays the sale off; see "Gift cards"                                                                    |
| Returns                      | `app/(dashboard)/app/sales/returns/*`                                                                   | `pages/api/returns/*` (see `docs/domains/returns.md`)                                                                                                                                                           |
| Receipt print (thermal 80mm) | `app/print/receipt/[id]/ReceiptPrintView.tsx`                                                           | `pages/api/print/order/[id].ts`                                                                                                                                                                                 |

Authentication is per-route, not one shared role list:

- **Permission-gated** (`requirePermission`): `sales.write` for `create-from-cart` (a gift card line included), `pos.operate` for the register list/detail and the register's gift-card lookups (`gift-cards/lookup.ts`, `gift-cards/presets/resolve.ts`), `pos.till.manage` to open or close a till (`tills/[id]/close.ts`), `pos.till.adjust` to clear a register block or reconcile a closed till (`tills/[id]/reconcile.ts`; the till detail page offers Reconcile to its holders). `sales.read` ("View orders") for till detail (`tills/[id].ts`) and running totals (`tills/[id]/summary.ts`): it is the key of both till pages, so granting a role the till screens in Roles also grants their data. The till list (`tills/index.ts`) serves the Till screen and the Till Reconciliation report, so it takes `{ anyOf: ["sales.read", "reporting.read"] }`. The POS does not use it: it reads its register's open till as `openTillId` from `GET /api/registers/[id]` (`pos.operate`), so "Operate register" alone does not open every till's history. `payment.take` ("Take payment") for an order's card links, `stripe/send-payment-link.ts` and `stripe/create-checkout.ts`, the key recording an order payment takes (`sales/orders/[id]/payments.ts`). Till close, till reconcile and both card-link routes were MANAGER/ADMIN (close: REGISTER/MANAGER/ADMIN) role lists until 2026-11-21, so Register and General Manager gain the card links, and General Manager gains closing and reconciling a till; create-checkout still takes its success and cancel URLs from the request body when given.
- **Session-only** (any signed-in user): `pages/api/print/order/[id].ts` (bare `getServerSession`).

REGISTER role exists specifically for counter staff; its POS-relevant permissions are `sales.write`, `sales.return`, `pos.operate`, `pos.till.manage` and `payment.take` — not `pos.till.adjust` (`lib/auth/permissionCatalog.ts`).

## Payment recording — `lib/paymentService.ts`

**What sits beside it, and why.** Code that `paymentService` and its callers both need lives a level below them, so no module imports one that imports it back (`__tests__/importCycles.test.ts`):

- `lib/paymentBalance.ts` holds `computeBalance`, the balance every screen and payment path uses; the gift-card lines read it without importing `paymentService`.
- `lib/payments/stalePendingSweep.ts` holds `sweepStalePendingPayments`, which calls both `paymentService` and `cardReaderPayments` (and `cardReaderPayments` imports `paymentService`).
- `lib/consignmentSales.ts` holds the consignment follow-ups a sale going ahead runs (`docs/domains/consignment.md`).
- `lib/money.ts` holds `round2` (`docs/domains/accounting.md`, "Rounding to cents").

Source of truth for the ERP-native `Payment` writes — POS tender, refund processing, store-credit usage, gift-card redemption, and the PENDING→COMPLETED processor lifecycle. It is not the only writer: imported POS payments bypass this and go through `runPaymentsImport` (`lib/adapters/legacyPos/runners.ts`), and `lib/billing/invoiceService.ts` creates manually recorded invoice `Payment` rows with `tx.payment.create` directly (labelled from `INVOICE_PAYMENT_LABELS`). An invoice's card payment link is not one of them: it goes through `startHostedCheckout` like the order routes.

**A payment's label is its method, never its purpose.** `Payment.paymentType` is what the sales journal maps to a GL account (`POS_PAYMENTS`), so a card payment must read "Card". Until 2026-10-27 `pages/api/portal/pay.ts` and `pages/api/stripe/send-payment-link.ts` wrote their own PENDING rows and labelled a partial payment "Deposit", the journal's deposit OFFSET label: the card money posted to the wrong account and the daily reconciliation left it out of tender. Every hosted checkout now writes through `recordPendingPayment`, which labels by method and fills the customer. Whether a payment is a deposit is the journal's call, from the invoice date (`settlesOf`). Migration `20261027120000_card_payments_not_deposit` relabelled the existing rows.

**One label catalog.** `METHOD_DISPLAY` (`lib/paymentMethodDisplay.ts`) is the only place a method's label is written. `INVOICE_PAYMENT_LABELS` (`lib/billing/invoiceShared.ts`) is derived from it for the six invoice methods; `applyInvoiceCardPayment` (`lib/billing/invoiceService.ts`) looks up the card GL mapping by `METHOD_DISPLAY.CARD`; and the POS tender buttons and receipt (`PosView.tsx`), the till summary (`TillView.tsx`) and the till's payment list (`till/[id]/TillDetailView.tsx`) read their words from it. Until 2026-10-28 each of those had its own copy. `__tests__/onePaymentLabelMap.test.ts` is the ratchet: a method written next to its label, or a tender label in a `label:` field, fails anywhere outside `paymentMethodDisplay.ts` and the POS adapter's source vocabulary (`PAYMENT_METHOD_MAP`, which maps the other way).

**Payment types a store sets up (`Tender`, 2026-10-29).** The built-in methods are a fixed enum, and until this change the register offered Cash, Check, Card and Gift Card; invoices offered Cash, Card, Check, Wire, ACH and Other. `FINANCE` existed, but no screen could record it, and a store could not add the finance companies, Zelle or trade-ins it actually takes. Now Admin › Setup › Payment Types (`admin/setup/payment-types`, `/api/tenders`, `admin.settings`) keeps the store's own types. The rules live in `lib/payments/tenders.ts`, and the client-safe contract in `lib/payments/tenderShared.ts`:

- **A tender is a name on top of a built-in kind** (rule 62). The kind is one of `TENDER_KINDS` (Finance, Wire, ACH, Other), the methods with no machinery of their own. Cash, card, gift card and store credit keep their drawer, processor and balance logic and can't be configured.
- **A payment records the tender, not the method the caller sent.** `resolveTenderPayment` sets `method` to the tender's kind, `paymentType` to its name, `tenderId` and `reference`. It refuses a switched-off tender, or a missing reference when `referenceRequired` is set. Both writers go through it: `recordPaymentTx`, via `labelPayment` (the register), and `recordInvoicePayment`, via `labelInvoicePayment` (the invoice screen).
- **The name is a GL label**, so `tenderNameProblem` refuses a built-in's label and the deposit offset's (`DEPOSIT_OFFSET_LABELS`), and creating a tender creates its `POS_PAYMENTS` mapping on its kind's account (accounting.md). Once a payment uses a tender, its name and kind are fixed; it is switched off, never deleted.
- **Offered where the store says:** `atRegister` (the POS fetches `GET /api/tenders?for=register`, gated on `payment.take`) and `onInvoices` (tRPC `billing.tenders`).
- **Refunds go back to the same tender:** `processRefund` copies `tenderId` with the label and method.
- **The till card shows each tender as its own tile.** `calculateTillExpected` returns `otherByType`, the Other bucket split by `paymentType`, so the close can be checked against each finance company's approvals. Store tenders never count toward expected cash.

`Payment.reference` holds what the payer quotes, such as an approval or contract number. Before this change an invoice payment kept a reference only for a check, in `checkNumber`, and dropped every Wire or ACH reference typed on the invoice screen. `storeTenders.integration.test.ts` covers all of it.

**The payments route takes no processor ids from the browser.** `POST /api/sales/orders/[id]/payments` used to pass `processorType` and `processorTxnId` from the request body to `recordPayment`. `processRefund` sends a refund to the processor those two fields name. So a `payment.take` holder could post a "card" payment carrying another customer's charge id, then refund it onto that customer's card. No screen sent the fields; only `recordPendingPayment` (hosted checkout) writes processor payments. The route now drops them.

**One way to start an online card payment: `startHostedCheckout`.** Four sites used to paste the same sequence (block a second open session, open the provider's checkout, write the PENDING row): `pages/api/stripe/create-checkout.ts`, `pages/api/stripe/send-payment-link.ts`, `pages/api/portal/pay.ts`, and `lib/billing/invoiceStripe.ts` `createInvoicePaymentLink`. They now call `startHostedCheckout({ target: { orderId } | { invoiceId }, amount, actor, force, description, customerEmail, metadata, urls })` in `lib/paymentService.ts`, and keep only their own auth, balance rule, response shape and wording. It:

- refuses while `findActivePendingPayment(target)` finds a PENDING, non-refund row on the same order or invoice younger than `PENDING_SESSION_LIFETIME_MS` (24h), by throwing `CheckoutAlreadyOpenError` carrying that row's id, amount and age; with `force` it voids that row (`voidPendingPayment`, `updatedBy` = the actor) and carries on;
- opens the session on `getActiveProvider()` in `AppSettings.currency` (the three order routes used to send a `"USD"` literal);
- writes the row through `recordPendingPayment(target, …)`: method `CARD`, label `METHOD_DISPLAY.CARD`, `customerId` from the order or invoice, `processorType` from the provider (rule 60), and `salesOrderId` or `invoiceId`, the structural binding the webhook routes on.

The invoice path had no guard before this: every call opened a fresh checkout for the full open balance, so the email, the client portal and the staff "Copy payment link" could all leave parallel sessions on one invoice. How each caller answers an open checkout:

| Caller                                      | Answer                                                                                                                | Screen                                                                               |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `stripe/create-checkout` (staff, order)     | 409 `{ error, existingPayment }`; `force: true` replaces it                                                           | none calls it                                                                        |
| `stripe/send-payment-link` (staff, order)   | same                                                                                                                  | order detail "Send Payment Link": confirm in staff words, then re-sends with `force` |
| `portal/pay` (customer, order)              | 409 in customer wording; `force: true` replaces it (the token scopes it to their own order)                           | `PortalOrderView`: confirm in customer words, then re-posts with `force`             |
| `client-portal/pay` (customer, invoice)     | same as `portal/pay`, for their own invoice                                                                           | `ClientPortalView`: same confirm                                                     |
| tRPC `billing.paymentLink` (staff, invoice) | `CONFLICT`, message "A payment link for $X is already open on this invoice (started N min ago)."; input takes `force` | invoice detail "Copy Payment Link": confirm, then calls again with `force`           |
| `sendInvoiceEmail`                          | sends the email without the pay button and logs a warning naming the open checkout                                    | —                                                                                    |

The HTTP 409 bodies still say "retry with force:true" (a contract for API callers); no screen shows it. The customer screens word their confirm with `lib/openCheckoutPrompt.ts` from `existingPayment`; declining shows nothing. The order detail page also keeps its manager "Void" on a PENDING row (`payment.void`). A 500 from the three order routes now says only what failed; the cause goes to `logError` (rule 11). `hostedCheckoutLabels.integration.test.ts` pins the row each site writes and the invoice guard.

**A voided or failed checkout can still be paid.** Ending a PENDING row in Holt (a `force` replacement, the manager's void, the stale sweep) does not close the session at the processor. If the customer pays it anyway, the webhook finds no PENDING row. Both `pages/api/stripe/webhook.ts` and `pages/api/square/webhook.ts` then call `reportUntrackedCheckoutPaid(providerTxnId, provider.displayName)` (`lib/paymentService.ts`): when a VOIDED or FAILED non-refund row has that `processorTxnId`, it raises `reportOpsAlert` naming the payment id, status, amount and order or invoice, saying the money was taken and never posted, so someone must record or refund it. It never records the payment. A COMPLETED row (a retried webhook) or no row at all stays silent. `untrackedCheckoutPaid.integration.test.ts` drives both webhooks.

Key invariants enforced by `recordPayment()`:

- One `Payment` row per call. Each tender slice is its own
  `POST /api/sales/orders/[id]/payments`; the schema has always supported
  multiple payments per order, and `recordPayment` has always accepted any
  positive amount.

  **The register now takes partial payments.** It used to send the full order
  total on every payment, so a deposit — a furniture store's normal transaction —
  could not be rung up at all, and a customer splitting across two tenders needed
  two orders. The POS screen now offers an amount (defaulting to the balance
  due), refuses more than the balance, and stays on the payment screen while a
  balance remains so the next tender can be taken. Nothing changed on the money
  path: the limitation was entirely in the screen.

- Payment status follows the function that wrote the row, not the tender type. `recordPayment()` always writes `COMPLETED`. Processor checkouts go through `recordPendingPayment()`, which writes `PENDING` and posts NO ledger entry; `completePayment()` flips it to `COMPLETED` and posts the ledger entry when the webhook confirms. An unpaid `PENDING` row ends as `FAILED` via `expirePendingPayment()` (webhook expiry event, or the `sweepStalePendingPayments` backstop after 24h; a row marked `processorConfirmedAt`, which the processor has said was paid, only after `PROCESSOR_RETRY_WINDOW_MS`, with an alert), or as `VOIDED` via `voidPendingPayment()` — either a `force` re-checkout replacing it, or the operator escape hatch at `POST /api/sales/orders/[id]/payments/[paymentId]/void` (`payment.void`). Voiding a payment that is no longer PENDING throws `VoidError`, which that route answers with 409 and its message (since 2026-10-30; `pendingPaymentLifecycle.integration.test.ts`).
- **Each move out of `PENDING` is one conditional UPDATE, and only the call that makes it writes anything else (ledger audit 2026-11-11).** `completePayment`, `voidPendingPayment` and `expirePendingPayment` each `updateMany … WHERE status = 'PENDING'` (`lib/paymentService.ts`); the loser of a race waits on the winner's row lock, then finds the row moved. They used to read the status and then update by id: two completions of one checkout (Square sends `payment.created` and `payment.updated` for one payment, and Stripe redelivers) both posted the `PAYMENT` ledger row, and a void or the stale sweep landing during a completion overwrote a just-`COMPLETED` payment, leaving its ledger row behind. Now `completePayment` returns `null` when it didn't make the move (already completed, or voided or expired first), and the webhooks then call `reportUntrackedCheckoutPaid`, which stays silent for a repeat and alerts for a voided or failed row. A void that loses answers `VoidError` ("payment N is completed"); an expiry that loses returns `null`. `completePayment` and `expirePendingPayment` never touch a refund row (`isRefund: false` in the condition). Tested in `paymentRaces.integration.test.ts`, which holds the customer's row so both requests are past their reads before either commits (`__tests__/helpers/locks.ts`); each race there failed on the code before (the card-and-recorded invoice race with the invoice lock taken out).
- `Payment.method` enum: `CASH`, `CARD`, `CHECK`, `GIFT_CARD`, `STORE_CREDIT`, `WIRE`, `ACH`, `FINANCE`, `OTHER`. Both `status` and `method` are nullable on the model, for imported rows. The string `paymentType` is the label: a built-in's `METHOD_DISPLAY` word or a store tender's name. A store tender's payment also carries `tenderId`, and any payment may carry a `reference`.
- **Customer-ledger atomic update** (Phase 0.5): every `recordPayment` runs inside a `$transaction` that ALSO appends a `CustomerLedgerEntry` and bumps `Customer.openArBalance`. The append is skipped only when there is no customer to ledger against (a walk-in on an unlinked order). Never skip the transaction wrap — drift detection (`lib/customerArDrift.ts`) will fire if the ledger and balance diverge.
- **Refund flow**: `processRefund()` writes a NEW `Payment` row with `isRefund=true` and `originalPaymentId` pointing at the original. The original is rewritten only for one status transition: once the refunds fully cover it, `processRefund` sets it `COMPLETED` → `REFUNDED`. The DB trigger from migration `20260428_payment_delete_immutability_trigger` rejects DELETE on `COMPLETED`/`REFUNDED`/`VOIDED` rows; UPDATE protection is deliberately deferred (that migration's header says why).
- **A refund the processor has can't be voided.** A card refund is reserved under the payment's advisory lock (`REFUND_LOCK_SPACE`, keyed on the original payment) and committed `PENDING`; then `callProcessorAndSettle` takes that lock again, in a transaction that writes nothing before the processor call, and holds it through the call and the settle (`REFUND_CALL_TX`, a 5-minute limit). The lock lives only as long as that transaction, so each of the provider's requests is cut off at `REFUND_REQUEST_TIMEOUT_MS` (`lib/payments/types.ts`, 30s): Square's as a whole-request deadline (two requests, one minute at most), Stripe's as the SDK's `timeout`, which drops a connection that goes 30s with nothing arriving (two requests tried twice: about two minutes when Stripe stops answering; a response still trickling in isn't cut off). Before 2026-11-13 they ran on the SDK's and `fetch`'s own limits (Stripe 80s tried three times per request, Square's `fetch` none of its own), long enough to outlive the transaction and free the lock mid-call. The provider's credential lookup takes a second pooled connection, so a pool held to one connection would wait for this transaction to end. `voidPendingPayment` on a refund row tries the same lock (`pg_try_advisory_xact_lock`) and answers `VoidError` ("with the card processor right now") if it's held. It used to void the row mid-call: the processor paid out, the settle found no `PENDING` row and returned success, so the money left with no `REFUND_ISSUED` row and the voided refund freed the cap to refund it again. Once the processor has said no, the lock is free and the refund can be voided as its message says. A void that lands between the reserve and the call wins, and the call then refuses to send anything (`RefundError`). A retry (`retryProcessorRefund`) waits on the lock and finds a refund another retry settled. Tested in `paymentRaces.integration.test.ts` ("a refund waiting on the card processor").

## Taking a payment on an order written earlier (2026-11-27)

The register's payment screen (`TakePaymentPanel` in `PosView.tsx`) only ever opened on the order the register had just created. A balance on an order written earlier, a deposit order being collected or a quote the customer came back to pay, could be paid by payment link or store credit and no other way: no cash, no check, no gift card, no card on the reader. Found while preparing the first card reader test, where the only sale a reader could be tried on was a new one.

- **The order page** offers **Take payment at the register** beside Balance Due, to someone who holds `payment.take` and `pos.operate` while the register module is on (`orders/[id]/page.tsx`, `canTakeAtRegister`), on an order that owes something and is not cancelled. It goes to `/app/sales/pos?order=<id>`.
- **The register's page** (`pos/page.tsx`) reads `order` and loads it through `orderToPayFromQuery` (`lib/sales/orderToPay.ts`): the order's number, what it comes to and what is paid (`computeBalance`, the same figures the order page and a payment link use), its customer, and whether a gift card line is still on it. Refused, with the reason shown as a toast and the ordinary register behind it: an order that is not there, a cancelled one, one with nothing left to pay (up to $1.00 owed reads as paid, as everywhere), and a viewer without `payment.take`, who is told only that their role can't take payments.
- **`PosView`** starts with that order as its `createdOrder`, what is paid as `paidSoFar`, and its customer selected (for store credit). Everything after is the screen a new sale gets: any tender, a part payment or a split, the card reader, and the receipt. The price breakdown is the new sale's own (`OrderBreakdown`); an earlier order shows its total and who it is for. **A register is chosen first**: the payment screen used to come before the register choice, which a new sale never noticed because it chose one before it had a cart.
- **New Transaction** returns to `/app/sales/pos`, so a reload does not come back to an order that is now paid.

No route changed: the screen posts to `orders/[id]/payments.ts` and `card-reader-payment.ts`, which always took an order id.

**Tested**: `__tests__/integration/orderToPay.integration.test.ts` (thirteen cases on the real database: nine on what the register is handed, four that render the two pages and check what they pass their screens). In a headless browser against the dev build and a seeded scratch database, through the real routes: from the order page's button, the register asked for a register, opened on the order's balance, took $1,000 in cash and the rest by check, and the order then read $0.00 due with no button; reopening the address said the order had nothing left to pay, and an unknown order said it was not found.

**Left open.**

- The balance is read when the screen opens. A payment landing meanwhile (a link the customer pays at the same moment) is not seen, and `recordPaymentTx` does not refuse a payment over the balance: the register's own check is the only one, as it is for a new sale. The card reader's start does refuse an amount over the balance and an order with a link still open.
- A register with no open till takes the payment with no till on it. For cash the payment screen has refused that since 2026-11-28 (next section); the routes still accept it. Whether they should refuse is the owner's to decide.

## The register a payment is taken at, and the register's lookup (2026-11-28)

Owner, on the first card reader test: "I need to be able to select what register to take the payment at, and I should also be able to look up sales from the pos", and gift cards with them.

**Which register.** The payment screen used whichever register the browser remembered (`REGISTER_STORAGE_KEY`, `lib/pos/registerChoice.ts`) and did not say which. An order sent to the register from its own page could land on a register with no card reader and no open till, and the way to another was back through the cart screen.

- The Take Payment header names the register and what it has (`PaymentRegister` in `PosView.tsx`): "At Register 2, Wintergreen Harbor Showroom (Till open · Card reader)", or "(No till open)", with **Change register**. Changing is not offered while a payment is out on a reader: that payment belongs to the reader's register.
- The chooser (`RegisterSelect`) says the same under each register (`registerHas`, `lib/pos/registerChoice.ts`): "Till open" or "No till open", always one of them since cash turns on it, and "Card reader" where it has one. `GET /api/registers` answers `hasOpenTill` and `hasCardReader` for each (`withWhatItHas`, `pages/api/registers/index.ts`): a till with status `OPEN`; a reader that is in use (`isActive`) and not a practice copy, as `registers/[id].ts` answers for one register. The list is read when the page loads and again each time the chooser opens (`loadRegisters("again")`), so a till opened since then shows.
- The tender chosen and what was typed stay through a change of register: they are `PosView` state, and choosing a register sets only the register and its store (`handleSelectRegister`).
- **Cash needs an open till where it is taken** (`cashNeedsTill`, `lib/pos/registerChoice.ts`). The payment screen reads its register's `openTillId` as it records a payment; when there is none it refuses cash with "No open till was found at this register, so cash can't be taken here. Open its till, or change register." Until this the register took the cash and it was in no till's count. The order page's cash Refund asks the same function (sales-orders.md). Every other tender is taken with or without a till, as before. **This is the two screens' check, not the server's**: `recordPaymentTx` and `processRefund` still accept cash with no `tillId`, and whether they should refuse is the owner's open question.

**The lookup** (`RegisterLookup.tsx`, on the cart screen above the customer, closed until **Look up a sale or a gift card** is pressed):

- **A sale**, by order number or customer name: `GET /api/sales/orders?search=…&limit=8`, from two characters up (`SALE_SEARCH_MIN`), run on Find or Enter and not as you type. Each result says what it is (`saleMoneyLine`, `lib/pos/registerLookupShared.ts`): "Owes $303.00 of $606.01", "Paid, $2,020.36", "Quote for …", "Cancelled", or "Return of $9,113.29" (a return is a sale of its own with negative amounts, and first read "Paid, -$9,113.29"). **Open** goes to the order. **Take payment** is offered to a holder of `payment.take` on a sale that owes something and is not cancelled (`saleTakesPayment`), and goes to `/app/sales/pos?order=<id>`: the address the order page's button uses, so the section above applies whole, the server's refusals included.
- The orders list answers each order's `balanceDue` from `computeBalance` (`pages/api/sales/orders/index.ts`), the figure the order page and a payment link use, so up to $1.00 owed reads as paid here too.
- `pos/page.tsx` keys `PosView` by the order on the address. Going from the lookup to an order starts the screen from that order's balance, not from the cart it left.
- **A gift card**, by its number: `GET /api/gift-cards/lookup?barcode=…`, the exact-match route the gift card tender and a card line use. It says what is left of what the card started with, and its state when it is not active (`giftCardLine`): "GC-700002: $11.28 left of $25.00". An unknown number shows the route's own "Gift card not found".
- **Who sees what.** The gift card check is the register's own key (`pos.operate`). The sale search reads the orders list, which is `sales.read`; the page passes `canFindSales`, and someone who operates the register without it is offered **Check a gift card** alone (`lookupLabel`), not a search that could only refuse them.

**Tested**: `__tests__/registerLookupShared.test.ts` (each line's wording, when a payment is offered, the label); `__tests__/refundPaymentShared.test.ts` (`cashNeedsTill`, `registerHas`); `__tests__/integration/registerLookup.integration.test.ts` on the real database (the register list's two flags, with a closed till and a switched-off reader reading as neither; the orders list's `balanceDue` with a cancelled line left out and $0.50 owed read as paid; the orders list refused to a role that only operates the register); and a case in `orderToPay.integration.test.ts` (the page's `canTakePayments`, `canFindSales` and key). In a headless browser against the dev build and a seeded scratch database, through the real routes: the lookup found a customer's sales with each line above and a gift card's balance; from **Take payment** the screen named its register; at a register with no till, $50 in cash was refused with the message above and nothing was recorded (the order's payments read from the database before and after); back at the register with the till, $100 in cash was recorded against that till. On a test server built from this change, with a simulated reader at one register: the payment screen read "(Till open · Card reader)", the chooser said the same of that register and "No till open" of the others, and **Change register** was not offered while $25 was out on the reader. Not exercised in a browser: the lookup as someone without `sales.read`.

**Left open.** The register's flags on the payment screen are as of the last read (page load, the chooser opening, or a cash refusal), so a till closed elsewhere meanwhile still reads "Till open" until one of those; the refusal itself reads the till afresh.

## Tills + Registers

**Register** = a named POS station (e.g. "Main Showroom Front Desk"). Static catalog.

**Till** = a single open-to-close session at a register. New row per open; never reused. Fields: opening cash counts (denominations), expected cash, closing counts, variance, status.

Lifecycle:

1. **Open** (`POST /api/registers/[id]/tills/open` with denomination counts or a raw `openingCash`) → status `OPEN`, opening cash computed from counts. Refused with `409` if the register is variance-blocked (see below). `openedById` (and `closedById` on close) is the caller's own active staff row, found by the session's User id (`sessionStaffMember`, staff-auth.md "Who the caller is"); `403` "Staff member not found" when there is none. Until 2026-11-21 both routes found it by the session's email.
2. **During shift** → `expectedCash` recomputed live as Payment rows accumulate against the till (`tillId` FK on `Payment`, `lib/paymentService.ts:calculateTillExpected`). It counts money that moved: `VOIDED`, `FAILED` and `PENDING` rows are left out, and a row with no status is counted (`countedPaymentWhere`, `lib/paymentBalance.ts`). This line said the opposite of `PENDING` and `FAILED` until 2026-11-27.
3. **Close** (`POST /api/tills/[id]/close`) → closing denomination counts + counted `actualCash` → variance = actual − expected → status `CLOSED`. This is where variance is actually computed and where the Phase 0.6 thresholds below are enforced.
4. **Reconcile** (`POST /api/tills/[id]/reconcile`, Adjust till counts, `pos.till.adjust`) → approves the already-computed variance → status `RECONCILED`.

**Closing under the till's lock (2026-11-27, `lib/tillLock.ts`).** The close adds up what was booked against the till, and nothing used to hold the till while it did:

- the sum was taken before the close's transaction, so a payment landing in between was left out and showed as an overage (over $100, a register blocked for a difference that was not there);
- a payment read the till as open and could be written against it after the close committed; a refund never checked the till at all;
- two closes at once both answered 200 and the second replaced the first's count; two reconciles at once both answered 200 and one approval note was written over.

Now two calls, each first in its transaction:

- `lockOpenTill(tx, tillId)`: whatever books money against a till takes its row `FOR SHARE` and checks it is `OPEN`. `recordPaymentTx` and `processRefund` call it. A payment gets the same error text as before ("Till N is not open (status: CLOSED)"); a refund gets a `RefundError` saying to open a till and refund again.
- `lockTillForChange(tx, tillId)`: `close.ts` and `reconcile.ts` take the row `FOR UPDATE`, then read the till, work out expected cash (`calculateTillExpected(tillId, tx)`), check the note and write, all inside the lock. The checks ahead of the transaction stay as a quick answer; the ones inside decide.

A booking in flight makes a close wait and is counted; a close in progress makes a booking wait and then refuses it. The second of two closes gets 400 "Till is already CLOSED", the second of two reconciles 400 "Till must be CLOSED before reconciliation".

Tested in `__tests__/integration/tillCloseAtomic.integration.test.ts`, with a second connection holding the till's row to line the two sides up.

Left open: a card reader payment is `PENDING` against the till while the reader waits (`recordPendingPayment` does not take the lock), and is not in the close's sum. If it is approved after the till closed it is recorded against that closed till, in its card total. Closing does not yet look for one.

**Variance discipline** (`lib/tillVariance.ts:classifyTillVariance`). The store sets two limits in **Settings › Till counts** (`AppSettings.tillVarianceNoteOver` / `tillVarianceBlockOver`, 5 and 100 by default, the strict end; a CHECK keeps the block above the note, and `tillVarianceLimitsProblem` refuses the rest at the settings route). `close.ts` and `reconcile.ts` read them through `getAppSettings` and judge `Math.abs(variance)`, so an overage counts like a shortage of the same size; each limit is "more than":

- **Over the note limit** → mandatory note. `close.ts` rejects the close (`400`) without one, naming the store's limit.
- There is no manager tier: the $20 one decided nothing, since every reconcile already needs Adjust till counts (`pos.till.adjust`), and it was removed with the constants (2026-12-12).
- **Over the block limit** → escalation: `close.ts` sets `Register.blockedAt` + `Register.blockReason` (the reason text names the till and the amount; `blockedAt` is the timestamp) in the same transaction that closes the till. `POST /api/registers/[id]/tills/open` refuses new opens (`409`) on a blocked register. **Clearing the block**: `POST /api/registers/[id]/unblock`, gated on the `pos.till.adjust` permission (MANAGER/ADMIN among the built-in roles), requires a `resolutionNote`; it nulls `blockedAt` (which is what actually unblocks opens) but appends the resolution to `blockReason` rather than erasing it, so the escalation's history survives the clear. `reconcile.ts` also re-applies the block defensively for any till that reaches `CLOSED` without having gone through `close.ts`'s check.

**The block on the Till screen (2026-12-12).** Until then a block could be cleared only through the API, and the open refusal named the route. Now:

- **Open Till** marks a blocked register "(blocked)" in its list.
- Choosing a blocked register shows "This register is blocked" and the block's reason, and **Open Till** is disabled.
- A holder of Adjust till counts sees **What was done about it** and **Clear Block**, which posts it as `resolutionNote` to `registers/[id]/unblock.ts`. The page asks for that key beside its own (`requirePage` `also`, `canClearBlock`). Anyone else reads "Ask someone who may Adjust till counts to clear it on this screen."
- After a close, the screen reads the registers again, so a block the close set shows at once.
- The open route's 409 says what to do in the app ("...must clear the block on the Till screen..."), and so does the reason a close writes to `blockReason`. Neither names a route.
- Clearing with no note answers 400 "Say what was done about the cash difference before clearing the block."

Held by `tillVarianceEnforcement.integration.test.ts`.

The store's own limits are held by `tillVarianceEnforcement.integration.test.ts` ("judges by the store's own limits") and `__tests__/tillVariance.test.ts`; the Settings area by `settingsAreas.integration.test.ts`. Migration `20261212120000_till_variance_limits`.

**The Open Till form's Date field is gone (2026-12-12).** The form sent a `tillDate` that the open route never read, so a till was always dated when it was opened (`Till.openedAt`). Nothing else used it, and a till opened for another day is not something Holt does.

`Register.blockedAt` / `Register.blockReason` — migration `20260801114847_till_variance_escalation`, additive/nullable, no backfill.

## Cash movements (planned, not yet shipped)

Phase 1 G8 in the master plan adds a `CashMovement` model for intra-day non-sale cash flow (drops to safe, change orders from bank, petty cash, no-sale drawer opens). Until then, till variance can be opaque (real shortage vs untracked legitimate movement).

## Gift cards

**A card's balance changes only when money moves (owner, 2026-11-11).** "If we can void something and the money disappears, that is not good accounting practice", and "everything must be transactional, be on a ledger". So:

- **`lib/giftCardLedger.ts` is the one way a balance changes.** `spendFromCard` (the register's `GIFT_CARD` branch in `recordPaymentTx`), `creditToCard` (a refund back to the card, a reload sold on a sale), `issueCard` (a card sold on a sale: ACTIVE, with an `ISSUANCE` row from $0; a number in use is refused) and `replaceCard`. Nothing takes a sale line's value back off its card: a gift card is never refunded (below). Each is a single conditional UPDATE in the caller's transaction with its `GiftCardTransaction` row: Postgres locks the card's row and re-checks the condition, so two spends of one balance can't both pass and a closed card is never touched. A card spent to $0 is `REDEEMED` and can be reloaded and used again.
- **A history row's `amount` is the signed change**: negative when value leaves the card, so `balanceBefore + amount = balanceAfter` and a card's rows add up to its balance (pinned by `giftCardLedger.integration.test.ts` on every card it touches). Rows written before 2026-11-11 aren't consistent (a standalone redeem wrote positive, Adjust an unsigned amount, an import its first value).
- **No Void, no Adjust.** Both routes are gone, with the standalone `[id]/redeem.ts`, which nothing called. A card is retired only by **moving its balance to a new card** (`[id]/replace.ts`, "Move to a New Card" on the card's page): the owner's "issuing a new one using the old one to pay for the new one". The old card ends `REPLACED` at $0 with `replacedById` pointing at the new one; a `TRANSFER` row on each card records the move. `VOIDED` stays in the enum for cards voided before; nothing writes it.
- **A refund of a payment made with a card** goes back on that card as a `REFUND` row, unless the card was retired: then the refund is refused with "Refund it to store credit instead" (owner: staff choose; the refund destinations today are the original payment or store credit).
- **A re-import** (`gift-cards/import.ts`) fills in only a card nothing has touched since it came in: it locks the card, takes the report's balance with an `IMPORT` row for any change, and refuses a card that was retired or used in Holt, saying which (Holt is the record once a card is here). An unreadable amount is reported, not read as $0.
- **Who may write a card** is a list with a reason for each (`__tests__/giftCardWriters.test.ts`, rule 65): the ledger module, the import, the notes route and the demo seed, whose cards now carry their issue row so their history adds up too. Selling a card writes none itself: `lib/sales/giftCardLines.ts` issues it through the ledger.
- `GiftCard` has `initialAmount` + `currentBalance`. Barcode is the redemption identifier.
- **A card is sold and reloaded as a line on a sale (owner, 2026-11-11)**, rung up at the register and paid like any sale; its value is a liability, not revenue, until spent. "The card goes live when the sale is paid in full", and "it also must be paid in full". The gift-card sale screen, `activate.ts` (a card with no payment), and the card page's Reload with `[id]/reload.ts` are gone.
  - **At the register** (`PosView.tsx`): a `GC` or `GC<n>` scan (`startCardLine`) opens a card form with the amount from that code's `GiftCardPreset` (`gift-cards/presets/resolve.ts`; a bare `GC` with no preset of its own takes a typed amount) and the card's number to scan. `addCardLine` looks the number up (`gift-cards/lookup.ts`): an open card is a reload, an unknown number a new card, a retired one is refused with `closedCardMessage` (`lib/sales/giftCardLineShared.ts`, which the gift-card tender's lookup uses too). Card lines are kept beside the product cart (`cardLines`), so no quantity, discount, price edit or stock applies to them; in Return Mode a `GC` scan is refused.
  - **The line** is `GiftCardCartLine` (`{ type: "GIFT_CARD", giftCardNumber, amount }`) in `lib/sales/giftCardLineShared.ts`, the one contract both sides import (rule 7). `create-from-cart` splits the cart into goods and card lines. `checkGiftCardLines` (`lib/sales/giftCardLines.ts`) refuses a line with no number, a number twice on one sale, an amount that isn't whole cents above zero (`parseCardAmount` and a whole-cents check), a retired card, any card while the Gift Cards module is off, and any card beside a return line (no exchange onto a card: the return's credit would pay for it with no payment, and a $0 sale has no payment to issue it). The goods alone are priced, taxed, held and judged for discount; each card is written after them (`cardLineRows`): `productId` null, `productName` "Gift card" or "Gift card reload", `partNo` "", `orderedQuantity` 1, `netPrice` and `listPrice` the amount, `vatRate`/`vatAmount` 0, `cost` 0, and `giftCardNumber`. The response's `subtotal` and `total` include the cards; the order's `totalTax` doesn't.
  - **What it isn't** (each read in source): stock (create-from-cart allocates product lines only, and `getActiveOrderLines` in `orderInventorySync.ts` reads `productId: { not: null }`), a PO (`raiseSpecialOrderPos` skips a line with no product vendor), a delivery piece (the register counts products; `deliveryFee.ts` `orderPieces` reads `COUNTED_ITEM_LINE`), taxed or discounted (it isn't in `priceCart`'s input: a card sold for less than it holds puts money on it nobody paid). Revenue, reports and the journal leave it out through `COUNTED_ITEM_LINE`; what the customer owes (`computeBalance`) keeps it in.
  - **Issued with the payment that pays the sale off**, in that payment's transaction: `issuePaidGiftCards(tx, orderId, actor)`. Every path that can pay an order off calls it (rule 42): `recordPaymentTx` (the register's tenders through `orders/[id]/payments.ts`, the order screen's Apply Store Credit, and `refundReturn.ts` applying a return's credit to what the original still owes), `completePayment` (the Stripe and Square webhooks, which the portal's Pay and payment links reach), and each change that lowers what's owed with no payment to follow: the line route's cancel, update, replace and remove transactions, and `setDeliveryFee`. With a card line waiting (counted, a number, no `giftCardId`) it locks the order (`FOR NO KEY UPDATE`, so two tenders landing together decide one after the other), and issues only when what's owed less what's paid is $0 or less exactly: not `balanceDue`, which reads up to $1.00 owed as paid. Each line is issued as it was rung up (`cardLineIntent`, from the line's `productName`, "Gift card reload" or "Gift card"): a reload gets `creditToCard(…, "RELOAD")` on its open card, a new card `issueCard`, each with reference "Order <orderno>" and the row's `orderLineItemId` set to the line (the journal reads it, below); then the line's `giftCardId` is set, so it's issued once. An advisory lock on the number (`CARD_NUMBER_LOCK_SPACE`) makes two sales issuing one number decide in turn. `issueProblem` refuses a reload whose card was retired (or is missing) since it was rung up, and a new-card line whose number another sale has issued since: a new card never reloads a card someone else holds. What happens then is the caller's (`onProblem`): the register's payment (`recordPaymentTx`) refuses, so the error shows and no money moves; a processor's payment (`completePayment`) and a line change have moved money already, so they `leave` the line unissued, log it (`logError`) and record why on the order once (`OrderChangeLog` `GIFT_CARD_NOT_ISSUED`), and the payment completes; staff cancel the unissued line, which gives its money back. Invoice payments don't issue (they pay an invoice, not an order's balance), nor does the payments import (onboarding; its orders have no card lines).
  - **No deposit on a sale with a card.** `create-from-cart` answers `allowSaleWithoutPayment: false` for it, so the register doesn't offer to go ahead unpaid; the amount hint says it's paid in full now, split across tenders if need be (`PayAmountHint`); once part is paid, "Skip payment" gives way to what's still due (`SkipPayment`). The server doesn't refuse a part payment: a payment link's deposit or the order screen can still take one, and the card waits for the rest.
  - **After the sale is written**, a card line is the card's number and the money paid for it. `giftCardLineChangeProblem(line, action)` (`lib/sales/giftCardLines.ts`) is the one gate: it refuses changing its price, quantity or product (update, replace, relink, hold), lets a note on, lets a line whose card isn't issued be cancelled or taken off a quote, and refuses everything but a note on a live card's line, its cancel and return included (below). The line route (`orders/[id]/line-items/[lineItemId].ts`, beside `deliveryFeeLineEditProblem`), a whole-sale cancel (`cancelOrder.ts` `cancelProblem`, ACTIVE lines), a new return (`returns/index.ts`), booking a return (`bookReturn.ts`) and the transactions that give a cancel's money back (below) all ask it (rule 42). The direct refund route (`orders/[id]/refunds.ts`) asks `directRefundProblem` inside the refund's transaction (`processRefund`'s `guard`) and refuses a refund on a sale with a live card line (counted, issued, no negative row tied to it), so the money paid for a card never goes back while the card keeps its value; the sale's other lines give theirs back through their own cancel or return. A card line isn't goods: a handover (`fulfilment/handover.ts`) marks only `isCountedItemLine` lines fulfilled, and the line route never reads a card line as gone to the customer, so a handed-over sale's card line can still be cancelled before its card is issued. A register sale is a quote until its first payment, so a quote can hold a card line: re-rating a quote's tax (`rerateQuoteTax.ts`) and the quote reports (`staleQuotes.ts`, the pipeline detail, `COUNTED_QUOTE_LINE`) read `COUNTED_ITEM_LINE`, and copying a sale (`duplicateOrder.ts`) leaves the card out.
  - **In the books** (`lib/journalEntry.ts` `CardLineMove`): the money paid for a card line is booked like any payment on its order, into the deposit liability before the order is invoiced and against the receivable after. On the day the card is issued, the sales journal moves it to the gift card liability (the account `POS_PAYMENTS`/"Gift Card" maps to, the one a redemption debits): Dr deposits (memo "Deposits to gift cards") or Dr AR, Cr 2-2127 ("Gift cards sold"). It reads the card's own ledger rows tied to a sale line (`SALE_LINE_CARD_ROW` in `giftCardLedger.ts`), and books a negative one (a take-back written while a store could refund cards) the reverse way. Accounting detail and the reconciliation: `accounting.md`, 2-2127.
  - **A gift card is never refunded** (owner, 2026-12-11, DECISIONS 57 as amended: "I don't think anyone would ever refund a gift card I am not sure that should be an option at all"). Once its card is issued, a card line's cancel, the whole sale's cancel, a new return and booking a return are each refused with the same message ("Gift card N is live, and gift cards aren't refunded: its value stays on the card for the customer to spend."), and the card keeps its value. There is no setting for it. The gate runs before any money moves, so each transaction that gives a cancel's money back asks again after taking the order's lock, the lock `issuePaidGiftCards` takes, and a card a payment issued meanwhile is seen and nothing goes back: `refuseLiveCards` in `cancelOrder.ts` (each whole-sale refund's `guard`, and `closeTheSale`) and `refuseLiveCardLine` (each of a line change's refunds, in `refundOverpayment`'s `guard`, and the line route's cancel transaction after `settleLineChange`).
  - Tested in `__tests__/integration/giftCardSale.integration.test.ts` (the race test fails with the lock taken out; a live card's line cancel, whole-sale cancel and return refused) and `giftCardSaleBooks.integration.test.ts` (the journal and reconciliation for a card sold alone and with a sofa delivered later; a live card's line cancel, whole-sale cancel, return, and a return already on its line at pay-out each refused with the card's balance, its rows and the money unmoved; a line cancel worked out before its card went live refused inside the refund's transaction; a direct refund refused; a stale second cancel of an unissued card line refused; a handed-over sale's unissued card line cancelled; a card issued by cancelling goods down to what's paid; a card beside a return refused; a processor's payment completing with its card left unissued; a new card refused on a number another sale issued; a day with no "Gift Card" mapping refused).
  - **Still open**: the server doesn't refuse a part payment on a sale with a card (above).
- **Legacy POS gift-card sales were never imported** until the Phase 0.5.6 backfill — historical liabilities are reconstructed from a POS "card # / amount / date activated" report (one-off).

## Stripe integration

Stripe is no longer the only processor: checkout creation and webhook verification sit behind a provider seam (`lib/payments/`, with `stripeProvider.ts` and `squareProvider.ts`), and the routes resolve a provider rather than calling Stripe directly.

- `lib/stripe.ts` — Stripe client resolution only (secret key DB-first from Settings, `STRIPE_SECRET_KEY` env fallback) plus the `STRIPE_TEST_EMAIL_OVERRIDE` escape hatch. Checkout-session creation and signature verification live in `lib/payments/stripeProvider.ts`.
- `pages/api/stripe/create-checkout.ts` (Take payment; no screen calls it) — creates a checkout session for an order's balance through `startHostedCheckout` (whichever provider is active), returns the redirect URL; the `PENDING` `Payment` row is written via `recordPendingPayment` (no ledger entry yet).
- `pages/api/stripe/webhook.ts` — Stripe's delivery endpoint. Signature verification is mandatory: with no webhook secret configured the route rejects outright. On a completion event it finds the `PENDING` `Payment` by `processorTxnId` and calls `completePayment`, which in one transaction sets it `COMPLETED`, posts the ledger entry, issues an order's paid gift cards, and for an invoice's checkout writes its `PaymentApplication` and `AR_PAYMENT` journal (`applyInvoiceCardPayment`, `lib/billing/invoiceService.ts`). If any of that throws (a missing `POS_PAYMENTS`/"Card" mapping, a metadata invoice that isn't the row's), nothing is written, the row stays `PENDING`, the route alerts and answers 500, and Stripe's retry finds the row and posts it whole. `completePayment` marks such a row `processorConfirmedAt` after the rollback: `expirePendingPayment` never fails it, `findActivePendingPayment` counts it at any age, and neither `voidPendingPayment` nor a `force` re-checkout voids it (the customer has paid; `CheckoutAlreadyOpenError` and `VoidError` say so, the billing router answers the invoice screen `PRECONDITION_FAILED` rather than the `CONFLICT` it offers to replace, and the portals tell the customer it went through, `paidNotYetRecordedMessage` in `lib/openCheckoutPrompt.ts`). Neither message suggests refunding it at the processor while it waits: the processor's next try would then record a payment the customer had been given back. That is the sweep's alert, once the row is failed. It waits for the processor's retry for `PROCESSOR_RETRY_WINDOW_MS` (three days, Stripe's retry window in live mode; Square's `[NEEDS VERIFICATION]`); past that, `sweepStalePendingPayments` fails it with the alert "Card payment taken but never recorded", and the order or invoice can take a new link while staff record the money by hand or refund it at the processor. Before 2026-11-13 the sweep failed it a day after the link was made, silently, and the retry then found nothing to post. A metadata invoice that isn't the row's fails every retry the same way, and ends the same way. Before 2026-11-13 the invoice step ran in a second transaction after the ledger entry committed, and a retry never came back for it: the customer ledger said paid while the invoice stayed open. When `completePayment` made the move, the route then runs `onPaymentReceived` (quote promotion, special-order POs); that step is not money and is not retried, since a retry finds the row `COMPLETED`, so a failure there is alerted as what it is (`followUpWebhookPayment`, "the order's next steps didn't run") and the route still answers 200. It used to answer 500 with an alert saying the payment hadn't reached the ledger, when it had. When it didn't, or with no `PENDING` row at all, it calls `reportUntrackedCheckoutPaid` (above). It also handles `checkout.session.expired`, ending the `PENDING` row as `FAILED`. `pages/api/square/webhook.ts` is the same below its signature check.
- **Idempotency**: `processorTxnId` is **not** unique on `Payment` — there is no unique index on it and no INSERT-on-conflict anywhere. Retried and doubled deliveries are safe because `completePayment`'s move is conditional on `PENDING` (above): of two at once, the second writes nothing. Stripe retries are normal and frequent, and Square sends two completion events per payment.
- Customer portal exposes a payment link per-order at `/portal/order?token=…`, which posts to `pages/api/portal/pay.ts` (JWT token auth, no login, rate-limited at 5/min per IP).
- `PaymentProvider.isConfigured()` answers whether the processor's credentials resolve, with no network call: Stripe needs its secret key, Square its access token and location id, each through the same `getStripe()` / `getSquareCredentials()` a payment uses. The Admin hub's getting-started checklist asks it of the active provider; "We take cash and checks only" (Settings → Integrations, `AppSettings.cashOnlyAcknowledgedAt`) satisfies that item instead. Tested in `__tests__/paymentProviderConfigured.test.ts`.

## Card readers (GAP-03, built 2026-11-25, run against Stripe in test mode 2026-11-28, not yet on a physical reader)

**Status, read this first.** Everything below is built and tested against a stand-in for Stripe. It has **not** been run against Stripe's API, its simulated reader or a physical reader: no Stripe key was available where it was built. The first run with a test key and the simulated reader (steps at the end of this section) is the check that the requests are accepted as written. Until a physical reader has taken a payment, GAP-03 stays open.

A register with a card reader sends a card payment to it; a register without one records a card payment by hand, as before. Readers go through Stripe Terminal's **server-driven** integration: the server creates the payment and hands it to the reader, and nothing runs in the browser. It works with Stripe's smart countertop readers (S700, WisePOS E and the like), not its Bluetooth mobile readers.

**Setup (Admin › Setup › Card readers, `admin.config`).**

- `CardReader` (migration `20261125120000_card_readers`): `label`, `registerId` (unique: one reader per register, nullable), `processorType` (rule 60), `processorReaderId` (unique), `processorLocationId`, `deviceType`, `serialNumber`, `isActive`. Holt keeps the processor's references and nothing about any card (DECISIONS 44).
- Adding a reader (`addCardReader`, `lib/payments/cardReaders.ts`) takes the code the reader shows, a name, a register and a Stripe location, registers it at Stripe, then records it; if recording fails, the reader is removed at Stripe again. A Stripe location is picked from the account's own, or created from the form. The country is typed, never defaulted (rule 63).
- The list asks Stripe for each reader's state (online, offline, removed there). Moving a reader to another register, switching it off and removing it (which also removes it at Stripe) are on the same screen. Each change writes `CARD_READER_CHANGED` to the audit trail.
- Routes: `pages/api/card-readers/{index,[id],locations}.ts`, all `admin.config`. The list returns the active registers too, so the screen does not need `/api/registers` (`pos.operate`).

**Taking a payment (`lib/payments/cardReaderPayments.ts`, routes on `payment.take`).**

- `GET /api/registers/[id]` now says whether the register has an active reader (`cardReader: { label, simulated }`); on a practice copy it always says none, so practice registers record a card by hand.
- **Start**: `POST /api/sales/orders/[id]/card-reader-payment` → `startReaderPayment`. Refused before anything reaches the reader: an amount over the order's balance, a register with no active reader, a till that is not open, a cancelled order, and an order with a payment link still open. Then `provider.createTerminalCheckout` (a `card_present` PaymentIntent, automatic capture, metadata `orderId` and `holt_reader_payment`, handed to the reader with `readers.processPaymentIntent`) and a `PENDING` `Payment` through `recordPendingPayment`: no ledger entry, `processorTxnId` = the PaymentIntent id, `processorData` = `{ cardReader: true, readerId }`, with the register, till and cashier on it. If the reader refuses (offline, busy), the PaymentIntent is cancelled and no row is written. A second start while one is out returns the one that is out.
- **Settle**: the register asks `GET …/payments/[paymentId]/card-reader` every two seconds → `settleReaderPayment`. Approved: `completePayment`, the same function a paid link goes through, then `followUpWebhookPayment` (quote promotion, purchase orders). Declined or failed: the PaymentIntent is cancelled at Stripe first (a declined one stays payable there otherwise), then the row is `FAILED` with the reason kept in `processorData.failure`; the next try is a new payment. Still waiting: nothing changes.
- **Cancel**: `DELETE` on the same route → `cancelReaderPayment`: clears the reader, cancels the PaymentIntent, then asks how it stands. A card that went through first is recorded, not voided. A card being authorized cannot be stopped (Stripe refuses both calls), and the answer is "still waiting" with that said. Otherwise `voidPendingPayment`.
- **The webhook is the backstop** for a register that closed mid-payment: `stripeProvider.extractCompletion` reads `payment_intent.succeeded` for a PaymentIntent carrying `holt_reader_payment` (a hosted checkout's PaymentIntent does not carry it and is ignored), and `pages/api/stripe/webhook.ts` completes the row as it does a link's. **The Stripe webhook endpoint must be subscribed to `payment_intent.succeeded`** as well as the two checkout events. Both paths can run at once; `completePayment`'s conditional update lets one post.
- **Two guards on other paths (principle 3).** A payment out on a reader is not voided as a bare row: `payments/[paymentId]/void` goes through `cancelReaderPayment`, and `startHostedCheckout` refuses to replace it with a link even with `force` (`ActivePendingPayment.onCardReader`). Either would leave it payable on the reader.
- **Refunds**: `stripeProvider.refund` refunds a reader payment by its PaymentIntent id (`pi_…`) directly; a link's Checkout Session is still resolved to its PaymentIntent first.
- **Test mode**: a reader whose `deviceType` starts `simulated` shows "Present a test card" at the register (`POST` on the settle route → `presentTestCard` → Stripe's `testHelpers.terminal.readers.presentPaymentMethod`). Refused for any other reader. A second button, "Present a declined card", sends `{ outcome: "decline" }`: the provider then presents Stripe's test card that is always declined (`card_present[number]`, the published 4000…0002), so a decline can be seen without a special amount (2026-11-27). Stripe's test amounts work too: with the default card an amount ending .05 is a generic decline and .01 is "call issuer".
- **The waiting panel shows a press as taken (2026-11-28).** On the owner's first run the panel's buttons gave no sign that a press had landed, and the reader's answer comes seconds later, with the next ask. A test-card button was pressed again meanwhile: the reader had finished, Stripe refused the second card ("This simulated reader is not currently processing a transaction."), and the register showed that as an error beside a payment that had gone as asked (`processorRefusal` answers 502 with the processor's words and logs it). Now the panel turns a spinner for as long as it is asking the reader, and `readerPanelSays` (`lib/pos/readerPanelShared.ts`) decides its line and buttons from what the screen is doing (`busy` and `presented` on the hook's `ReaderPayment`): while a press is on its way to the server nothing else is taken; once a test card has been presented the two test-card buttons stay off until the reader answers ("Card presented. Waiting for the reader's answer..."), and Cancel is available again; a cancel says "Cancelling it on the reader..." while it is asked. The tender button turns the same mark beside "Processing...". **The line sits under the buttons and no button changes its words**: shown above them, it moved them down a line, and the point just pressed was then over Cancel. The server is unchanged, so a second card sent from another tab still gets Stripe's refusal.
- **The stale sweep asks first** (2026-11-27): `sweepStalePendingPayments` hands a reader payment still `PENDING` after 24 hours to `closeStaleReaderPayment`, which settles it with the processor before closing it. Approved: recorded through `completePayment`, and not counted as swept. Declined: cancelled at the processor and `FAILED`. Still waiting: cancelled on the reader and at the processor, then `VOIDED`, with the order's history saying `system` and the sweep did it. Processor unreachable: logged and left `PENDING` for the next sweep, never failed on a guess. Before this the sweep failed the row unasked, so without the webhook a card approved after the register stopped asking was failed with the money taken.
- **A voided reader payment stays a reader payment** (2026-11-27): `voidPendingPayment` leaves only the reason in `processorData`, so `cancelReaderPayment` puts `{ cardReader, readerId }` back beside `voidReason`, as a declined one keeps `failure`. Before this a cancelled row forgot its reader and asking about it again answered 404. `cancelReaderPayment` takes the reason: the register's Cancel uses the default, the order's Void passes the reason sent with it (the register's wording replaced it before), and the sweep passes its own.
- **Help**: `app/help/card-readers.md`, opened from the "?" on the setup screen. It opens with a note that readers are not yet proven on a physical reader; take the note out once the first run below is done.
- **Voiding from the order (2026-11-27)**: `GET /api/sales/orders/[id]` marks a payment sent to a reader (`onCardReader`), and the order page words its Void for it: it asks to cancel the card payment waiting on the reader, says a card that has already gone through is recorded instead, sends its own reason, and reloads the order when the void is refused. Before this it spoke of a payment link.
- The seam (`lib/payments/types.ts`) carries the reader methods for any processor; Square still declares `terminal: false`.

**Tested**: `__tests__/stripeCardReader.test.ts` (what is sent to Stripe and how its answers are read, 14 cases) and `__tests__/integration/cardReaderPayments.integration.test.ts` (18 cases on the real database, four of them the stale sweep and one the order's Void: nothing in the books while waiting, posted once under concurrent asks and after the webhook, declined, resumed, cancelled, approved-before-cancel, cannot-stop, each refusal, reader offline, no forced link over a reader payment, test card, declined test card). Removing the reader guard in `startHostedCheckout`, the cancel-at-Stripe on a decline, or the approved-before-cancel check each fails one of them.

The panel's own states are in `__tests__/readerPanelShared.test.ts` (five cases), and were run on a test server against Stripe's test mode (2026-11-28): after one press of "Present a declined card" all three buttons were off and dimmed, two more presses at the same point sent nothing (one `POST` reached the server), each button was at the same place before the press, after it and once the card was presented, the decline arrived as "Your card was declined." with no error beside it, and an approval and a cancel behaved the same way.

**First run against Stripe: done 2026-11-28, test mode, a simulated reader, on a local test server seeded at full scale.** Every step below went through the screens a cashier uses, with no code change needed.

| Step                                                                         | What Stripe and Holt did                                                                                                                                                                                            |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add a reader (`simulated-wpe`, a new location, a register with an open till) | The location was created, the reader registered as `simulated_wisepos_e` and listed as Online, "Simulated (test mode)"                                                                                              |
| $400 on an order owing $927.16, "Present a test card"                        | Approved. The payment is `COMPLETED` with brand visa, last four 4242, the PaymentIntent id, the till and the register; the customer's ledger took a PAYMENT; the screen said "$400.00 recorded — $527.16 still due" |
| $100, "Cancel card payment"                                                  | Cancelled on the reader. The row is `VOIDED` with the reason and its reader kept                                                                                                                                    |
| $50, "Present a declined card"                                               | "Your card was declined." The row is `FAILED` with that message; nothing in the books                                                                                                                               |
| Refund the $400 (`POST orders/[id]/refunds`, by its PaymentIntent id)        | Refunded. The payment is `REFUNDED`, a refund row carries Stripe's refund id, the ledger took a REFUND_ISSUED, and the order owes $927.16 again                                                                     |

Not covered by that run: a physical reader; the webhook path (a register closed mid-payment), which needs Stripe to reach the app; a new sale rung at the register, as opposed to an earlier order (the same screen and routes); and a refund from a screen: on that day no screen offered a bare "refund this payment" (line cancels and returns refund through `processRefund`), so the route above was called from the signed-in session. The order's payment list has had a Refund action since (sales-orders.md, "Refunding a payment from the order"), and later that day a $25 reader payment was refunded through it against Stripe's test mode.

The steps, for the next deployment:

1. Settings › Integrations: the Stripe **test** secret key. No webhook is needed for this run: the register asks Stripe every two seconds. (The webhook covers a register closed mid-payment; Stripe has to reach the app for that, so locally it needs the Stripe CLI forwarding events, or a deployed instance, with the endpoint subscribed to `payment_intent.succeeded`.)
2. Admin › Setup › Card readers › Add a reader, code `simulated-wpe` (or `simulated-s700`, `simulated-s710`, `simulated-t600`: Stripe's codes, test keys only), a new location with the store's address, and a register that has an open till.
3. At that register, ring up a sale, choose Card, send it to the reader, press "Present a test card". Expect the receipt, and the payment on the order with the card's brand and last four (Stripe presents a Visa ending 4242).
4. Repeat and cancel instead; repeat with "Present a declined card"; refund one from the order.

Stripe's own sample shows a simulated reader's `status` as `offline` when read back; on the run above it read Online.

**Left open.**

- **Not run on a physical reader, and the webhook path not exercised** (above). The two questions the first run was to settle were checked against Stripe's docs and the installed library on 2026-11-27, and the run on 2026-11-28 bore both out:
  - The payment is created with `payment_method_types: ["card_present"]`. Stripe's current guide names `allowed_payment_method_types`, but in the library Holt pins (stripe 22.6.2, API `2026-08-26.dahlia`) that parameter's typed values do not include `card_present`, while `payment_method_types` is still documented as the list a PaymentIntent can use. **Look at this again when the Stripe library is next upgraded**: the guide describes the newer API.
  - A reader payment is refunded with the Refunds API by its PaymentIntent id, which is what `stripeProvider.refund` does. Stripe: online refunds work on every card network except Interac, which needs the card present. Interac (Canada) is not handled.
- Two cashiers sending the same order to a reader in the same instant can both pass the "one in flight" check; the second replaces the first on the reader and the first's row waits until cancelled. The button is disabled while one is out, so this needs two screens on one order.
- A card surcharge (GAP-03's rider) is not built: where the store's state allows one is the owner's to decide.
- Tipping and receipts on the reader are not used.

## A product's line price

A scanned or searched product goes onto the cart at its retail price, from
`lib/pos/cartPricing.ts:catalogRetailPrice`. New Quote uses the same helper.

During a scheduled sale (GAP-06 part B, DECISIONS 60) that price is the sale price:
`GET /api/products` and `/api/products/find-by-identifier` answer today's price, on
the store's day, in `baseRetail`, with `regularRetail`, `onSale` and `saleEndsOn`
beside it (`lib/pricing/salePrice.ts`). The screens never decide "today":
`catalogSale` only reads `onSale`. The search results show the regular price struck
through beside the sale price (`RetailPriceTag`), and a POS cart row or quote line
added at a sale price says SALE with the regular price struck through, while its
price is still that sale price (`lineSale`; a typed-over price drops the note). On the
server the line's list price is the sale price too (`catalogLinePolicies`), so a sale
line needs no manager approval and a further discount is measured from the sale price
(see "Discounts and manager approval"). Lines already saved on a quote or order keep
their price when a sale starts or ends. A line still on an open POS cart or New Quote
draft keeps the price it was added at on screen, but is judged when the cart is checked
out or the quote saved (`create-from-cart`), against that moment's price: if the sale
has ended since (its last day passed, or it was ended early), its sale price is now
below the list price and counts as a discount, so at the default limit of 0 it asks
for a manager's approval. Removing the line and adding it again takes today's price.
Nothing re-fetches an open cart's prices. A
product with no retail price is refused with a message naming where to set it
(`noRetailPriceMessage`), and the search results label it "No price"
(`components/sales/RetailPriceTag.tsx`). Zero counts as no price, because an
import or `products/quick-create.ts` writes 0 where there was none.

Until 2026-10-27 both screens priced such a product at two and a half times
its cost, one business's markup (USE-04b). The server could not have caught
it, since `create-from-cart` takes the client's unit price (step 1 below), so
the refusal lives in the screens. `__tests__/noInventedMarkup.test.ts` fails on
any new cost times a constant in `src`, and on either screen pricing without
the helper. A cashier can still change a line's price once it is on the cart.

**A trade customer's tier (GAP-06 part C, 2026-11-14, DECISIONS 61).** The customer
search returns the customer's `tradeTier` (only an active one). On the register and
New Quote each line keeps the `retail` it was listed at, whether the product may take
a tier (`tradeEligible`, from the product lookup), whether someone typed its price
(`priceTyped`), the tier percent in its price (`tradePercent`), and, from the product
lookup, whether its price is a sale price (`onSale`) and whether the store lets a tier
come off a sale price (`tradeDiscountOnSaleItems`); `tierFieldsFromLookup` builds these
for both screens. Adding a product, or picking, changing or removing the customer,
prices every untyped line through `priceLineForTier` (`lib/pricing/tradeTier.ts`): an
eligible line at its price today (the sale price while a sale is on) less the tier,
rounded to the cent, with "Trade 20%" under its price; a sale item with the store's
setting off, a return, an ineligible product or a configured or custom line at its own
price. A tier-priced sale line still says SALE (`lineSale` reads an untyped line's
`retail`). Removing the customer
restores retail. A price typed on a line keeps it from then on. The server judges the
price it is sent (below); it doesn't set it. Detail:
`docs/domains/pricing-catalog.md` "Trade tier pricing".

## Order creation from cart

`POST /api/sales/orders/create-from-cart` (`pages/api/sales/orders/create-from-cart.ts`):

1. Reject an empty cart, and a gift card line that can't be sold
   (`checkGiftCardLines`, "Gift cards" above); there is no product-exists,
   qty > 0 or price-sanity check here. Line money is computed
   by `lib/pos/cartPricing.ts:priceCart`, the same module the POS screen
   prices with, so the stored numbers can't diverge from what was charged.
   The order discount is split across positive lines by cumulative rounding.
   The shares sum to the discount exactly, none is negative, and none exceeds
   its line. The old "last line takes the remainder" split gave four $0.01
   lines with $0.02 off the shares [.01, .01, .01, -.01]. This is fuzzed in
   `__tests__/fuzz/cartPricing.fuzz.test.ts`.
2. Compute tax via `src/lib/tax/resolveTaxRate.ts`: customer exemption
   (`Customer.taxExemptReasonId`, copied onto the order as
   `SalesOrder.taxExemptReasonId` so Tax Summary files the sale as exempt), then
   the customer's own district override, then the selling store's district
   (`StoreLocation.taxDistrictId`), then `AppSettings.defaultTaxDistrictId` —
   never a hardcoded district. Rate is then banded per line against each
   line's discounted amount (`TaxRule.triggerPrice`/`startPrice`/`stopPrice`),
   not a single flat percentage for the whole order. See that file's header
   for the full order and what it deliberately does not evaluate yet
   (chained rules, tax-included pricing, per-product tax groups).
   When the active store resolves no district (none of its own, no default),
   the sale still goes through at 0% tax, and the POS shows an amber banner
   saying so (`components/sales/NoTaxDistrictBanner.tsx`, USE-08). The fact
   comes from `taxDistrictConfigured` on `GET`/`PUT /api/staff/active-store`
   through `useActiveStore`; the rule is `taxDistrictConfigured()` in
   `lib/gettingStarted.ts`, unit-tested in `__tests__/gettingStarted.test.ts`.
3. Generate orderno via `lib/orderNumber.ts` `nextOrderNumber()`:
   `<prefix>-YYMMDD-NNN`, the prefix from `AppSettings.orderNumberPrefix`, else
   the business's initials (`lib/numberingPrefix.ts` `effectivePrefix`, #192).
   It carries no store code (per-store prefixes are master plan G1 / Phase 1)
4. Create `SalesOrder` (at `status: "QUOTE"`) + line items in one transaction.
   Inventory allocation runs inside that same transaction, over PRODUCT lines
   only — CONFIGURED/CUSTOM lines mint a new `Product` here and have no stock
   position by construction.
5. No payment is recorded here. The POS posts the tender separately to
   `POST /api/sales/orders/[id]/payments`, which calls `recordPayment` and then
   `onPaymentReceived` — that is what promotes QUOTE → ORDER and creates the
   draft POs.
6. With `deliveryMethod: "DELIVERY"` and a `deliveryFee`, write the fee through
   `setDeliveryFee()` in the same transaction (sales-orders.md, "Delivery fee").
   A fee on a sale that isn't a delivery is a 400, and so is one while
   POS Transactions/"Delivery Fee" is unmapped; either way no order is written.
   The register's fee field (`sales/pos/DeliveryFeeField.tsx`) fills in the zone's
   fee from `GET /api/sales/delivery-fee-quote` and follows the zone until staff
   type their own. The order also records `storeLocationId`, which it didn't before.
7. Before the transaction, judge the sale's discount (pos.md, "Discounts and
   manager approval"). A discount past what the seller may give is a 403 with
   `code: "DISCOUNT_APPROVAL_REQUIRED"`, and no order is written; resent with a
   manager's `discountApproval`, it goes through and the approval is logged.
   Each line records `listPrice`.
8. Return the order id plus the server-priced subtotal / order discount / delivery
   fee / tax / total.

## Splitting a sale (GAP-07, since 2026-11-03)

Someone with "Reassign salesperson" sees **Split the sale with** on the
register and the quote builder: a colleague, and their own share (the store's
default from Admin › Settings › Split sales, 50 to start). `create-from-cart`
takes `splitWithId` and `splitPercent`, refuses a split from anyone without the
permission (403), a partner who is the seller, gone or unknown, and a share
outside 1-99, and records the share on the order. Every report then credits the
seller their share and the partner the rest (commission.md "Split sales").

## Discounts and manager approval

**A discount follows the store's policy (GAP-06, 2026-10-30).** How a store
runs discounts is its own business (owner: "some businesses may let everyone
apply a discount, some may have a limit, and other may always need a
manager"). Holt ships the locked-down choice. `lib/sales/discountApproval.ts`:

- **Who may discount alone.** A role holding "Apply discounts" (`sales.discount`,
  read through the gate's `also` so impersonation is honoured) may give any
  discount. Anyone else may take up to `AppSettings.discountLimitPercent` off a
  line (Settings › Discounts). That defaults to 0, so every such discount needs a
  manager until the store loosens it.
- **What counts.** A line sold below its baseline: a discount entered at the
  register, a price typed below the product's list price (its retail, or its sale
  price while a scheduled sale is on; `catalogLinePolicies`), a
  replacement or price edit below the line's recorded list, or a delivery fee
  below its zone's (a waived fee is 100%). The baseline is the list price, or on
  a line a trade customer's tier applies to, the price the tier entitles them to
  (GAP-06 part C): a trade sale at that price needs no PIN, and a further discount
  is measured from it. It is measured per line
  (`largestDiscountPercent` in `lib/sales/discountPolicyShared.ts`), so a deep
  cut on one small line can't hide in a large sale. Returns are not discounts.
- **Approval.** The screen (`components/sales/useDiscountApproval.tsx`) shows the
  managers who can approve: active staff holding the permission, with a PIN set
  (`GET /api/sales/discount-approvers`). The chosen manager enters their PIN, and
  the request is sent again with `discountApproval: { approverId, pin }`.
  - The PIN is checked before the sale's transaction, so a wrong try counts even
    though the sale is refused. Five wrong tries lock the PIN for fifteen minutes.
  - An approval is an `OrderChangeLog` row, `DISCOUNT_APPROVED`, naming the
    manager and the percent.
- **Every route that can sell below list calls `authorizeDiscount()`**:
  - `create-from-cart` (the register and New Quote);
  - `orders/[id]/line-items` (add a line);
  - `line-items/[lineItemId]` (`update` with a price, `replace`, and `relink` on an
    open sale);
  - `orders/[id]/delivery-fee`.

  A `relink` changes what the line's price buys: on a quote or order, a counted line's
  stock commitment and pick list follow its `productId`. So relinking one to another
  product is measured as replacing it is (`catalogLinePolicies` on the new product,
  with the line's own price), and the line records the new product's list and trade
  price. Relinking a cancelled or replaced line, or a line on a closed sale, only
  changes how it reports and asks for nothing. Until 2026-12-21 relink ran no check,
  so a $50 line relinked to a sofa put the sofa on the pick list at $50
  (`discountPolicy.integration.test.ts`).

  A route called directly with no `access` (as the integration tests do) holds
  nothing extra, the locked-down default.

- **The saving.** `OrderLineItem.listPrice` is the unit price a line was listed
  at; lines written before 2026-10-30 have none. The order screen shows "List …
  · saved …" under a discounted line, and the receipt and the printed invoice
  show "You saved". A line sold at a trade tier's price also records
  `tradeTierId` and `tradeDiscountPercent`, and the order screen adds
  "Trade N%"; its `listPrice` stays the retail, so the saving is the whole one.
- **Not covered:**
  - B2B proposals and the HD proposal import price their own lines and do not go
    through this;
  - a configured (made-to-order) line's list is the price the configurator
    sent, so a configured price typed lower is not caught.

  Both are in ROADMAP (GAP-06). The POS then shows its own take-payment panel; it does not navigate to
  the receipt-print page (see the auto-print gap below).

## Receipt print

`app/print/receipt/[id]/ReceiptPrintView.tsx` — 80mm thermal, 203 DPI. The receipt is drawn onto a canvas at 640px wide (80mm at 203 DPI) and printed as a bitmap, not as HTML text. The browser handles the print dialog. The printed page is 80mm wide and exactly as long as the drawn receipt (`lib/receiptPage.ts` `receiptPageRule`, two lengths). It asked for `size: 80mm auto` until 2026-10-17 -- invalid CSS, so the browser dropped it, the global landscape-Letter `@page` in `globals.css` won, and "Save as PDF" gave an 11x8.5in page with a strip of receipt on it (measured with headless Chrome; `__tests__/receiptPage.test.ts`). The store tagline (`AppSettings.tagline`) prints under the name and the store's returns note (`AppSettings.receiptFooter`, Admin -> Settings) at the foot, so both must be written for customers; an unset footer prints nothing. Order data comes from `pages/api/print/order/[id].ts`, which is session-checked but NOT rate-limited — the 30/min limiter is on `pages/api/print-label.ts`, a different surface.

No auto-print on order confirmation yet (master plan G3 / Phase 1).

## Verification checklist (before touching POS code)

- [ ] Read `docs/domains/sales-orders.md` for status derivation conventions
- [ ] Confirm any new `recordPayment` caller wraps in `prisma.$transaction` and appends to `CustomerLedgerEntry`
- [ ] Verify auth against the per-route list above — POS routes are a mix of `requirePermission`, `requireAuthWithRole` and session-only; there is no single role list to copy
- [ ] Test the iPad Pro 12.9" view — POS is the most touch-heavy surface in the app
- [ ] If touching till math, verify the `Payment.tillId` FK is set on the recorded payment

## Test coverage

| File                                                                              | Coverage                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `lib/paymentService.ts` (recordPayment, processRefund)                            | Real-DB integration in `__tests__/integration/paymentServiceLedger.integration.test.ts`                                                                                                                                                                                                                                                                                                          |
| `lib/giftCardLedger.ts` (every balance change)                                    | `__tests__/integration/giftCardLedger.integration.test.ts`: two spends of one balance, $0 to Redeemed and a reload, a refund back on the card, moving a balance to a new card, a retired card refused everywhere, a re-import, and every card's history adding up                                                                                                                                |
| `lib/customerLedger.ts` (atomic ledger append)                                    | Unit + real-DB integration                                                                                                                                                                                                                                                                                                                                                                       |
| `lib/tillVariance.ts` (classifyTillVariance, limit boundaries, limits validation) | Unit tests in `__tests__/tillVariance.test.ts`                                                                                                                                                                                                                                                                                                                                                   |
| Till close/reconcile/open/unblock (variance discipline, register block)           | Real-DB integration in `__tests__/integration/tillVarianceEnforcement.integration.test.ts`                                                                                                                                                                                                                                                                                                       |
| PENDING-payment lifecycle (find-active / void / expire / sweep)                   | Real-DB integration in `__tests__/integration/pendingPaymentLifecycle.integration.test.ts`                                                                                                                                                                                                                                                                                                       |
| Stripe and Square webhook routes                                                  | Real-DB route tests with the provider's verification stubbed: `untrackedCheckoutPaid.integration.test.ts` (no `PENDING` row) and `paymentRaces.integration.test.ts` (two completions at once post once; an invoice's checkout posts whole or not at all, and the retry posts it). Signature verification itself has no route test; `__tests__/stripeProvider.test.ts` covers `extractExpiration` |
| Card readers                                                                      | `stripeCardReader.test.ts` (stand-in Stripe client) and `cardReaderPayments.integration.test.ts` (real DB, stand-in Stripe); see "Card readers". Not run against Stripe                                                                                                                                                                                                                          |
| Register choice and lookup                                                        | `registerLookupShared.test.ts`, `refundPaymentShared.test.ts` (`cashNeedsTill`), `registerLookup.integration.test.ts` (real DB, through the routes' gates); see "The register a payment is taken at, and the register's lookup"                                                                                                                                                                  |

## Known gaps (master plan Phase 1)

- **G1**: per-store sales prefix config — the orderno prefix is configurable per business since #192 (`AppSettings.orderNumberPrefix`), but there is no per-store code in it yet
- **G2**: shipped — `lib/inventory/allocation.ts` commits free stock at order creation (`allocate`, inside `create-from-cart`'s transaction), deletes it at `FULFILLED` (`consume`) and returns it at `CANCELLED` (`release`). Overselling is deliberately still allowed: `allocate` records a shortfall and never blocks the sale.
- **G3**: receipt auto-print on order confirmation
- **G8**: `CashMovement` model + UI for intra-day non-sale cash flow
- **Card readers (GAP-03)**: built, and run against Stripe in test mode with a simulated reader (2026-11-28); not yet on a physical reader; see "Card readers" for what is left
- **Split tender UI**: shipped. The payment screen takes an amount ("Amount to take now"), records it and stays for the next tender until the order is paid off (`afterPaymentRecorded`); seen 2026-11-27 taking cash and then a check on one order
- **C8**: shipped 2026-11-13 — completion idempotency rests on `completePayment`'s conditional `PENDING` → `COMPLETED` update (still no `processorTxnId` unique index), tested with two deliveries at once in `paymentRaces.integration.test.ts`.

---

Last verified: 2026-08-01; "A product's line price" during a scheduled sale 2026-11-14 against source; the register block on the Till screen and the Open Till form 2026-12-12.
