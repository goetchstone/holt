# Purchasing & Receiving

Purchase orders track vendor orders from creation through receiving. POR numbers uniquely identify each line item across the PO lifecycle.

## Key Concepts

- **PON** = Purchase Order Number (e.g., `PON00001`). Unique per PO.
- **POR** = Purchase Order Request (e.g., `POR00001`). Unique per line item. A POR is created when an item needs ordering and follows it through PO placement and receiving.
- **GIP** = Goods In Process number. Assigned when items are received. Used with POR as the compound unique key for ReceivingRecords.

## Data Flow

```
Item needs ordering -> POR created in the POS
  -> POR placed on a PO (gets PON) -> PO sent to vendor
  -> Vendor ships -> PO received in the POS (GIP assigned)
  -> ReceivingRecord created in our system
```

Daily imports:

- `runPurchaseOrdersImport` -- creates PO + items from `Inbound_Items`/`Prior_Day_POR_Export`
- `runReceivedItemsImport` -- creates ReceivingRecords from `Prior_Day_Received_Items`
- `runInboundItemsImport` -- updates ESD from `<Org>_Inbound_Items` (no POR#)
- `runTempItemsImport` -- creates draft PO items from `Prior_Day_Temp_Items`

## PO Status

`derivePOStatus()` maps: "received" -> RECEIVED_FULL, "part received" -> RECEIVED_PARTIAL, "cancelled" -> CANCELLED, default -> CONFIRMED.

**Auto-recalculation**: The receiving import (`runReceivedItemsImport`) now auto-updates PO status after processing each batch by comparing total received items to total ordered items. Migration `20260408_recalculate_po_status` fixed the historical POs that had stale statuses. Going forward, PO status stays in sync automatically as receiving records come in.

**0-qty lines are excluded from the recalc** (the 0-qty PO line receiving-status incident, CLAUDE.md rule 39). The POS sometimes exports a PO line that was zeroed out at source (`orderedQuantity = 0`) but not removed. These are effectively cancelled lines -- they must not count toward the "total ordered items" denominator or the PO gets stuck at RECEIVED_PARTIAL forever. The recalc filters both counts to `orderedQuantity > 0`, and the UI renders 0-qty lines as an `N/A` badge (not "Pending"). Pure helper: `classifyPOReceiptStatus()` in `lib/adapters/legacyPos/shared.ts` (this said `lib/importHelpers.ts`). Native receiving (`purchasing/orders/[id]/receive.ts`) uses `nativeReceiptStatus()` in `lib/purchasing/receiptStatus.ts`, which also leaves zero-quantity lines out of both counts (it did not until 2026-10-17). The two still disagree on "partial": native counts any quantity, the import a complete line -- an open owner decision.

**Native receiving into stock** (since 2026-10-17, `lib/inventory/receiving.ts`): Damaged and Wrong Item go to the store's quarantine place (`lib/purchasing/receiptConditions.ts`, the list the Receive PO screen offers); a line raised for an open order -- its own line, or a PO raised for the whole order -- arrives committed to the order up to what it still needs, the rest free; quantities parse as fractions. See `docs/domains/inventory.md` "Document flows".

**Tags printed all at once after a receipt** (the Receive PO screen, `ReceivePOView.tsx`): the receipt's `printItems` carry each line's quantity received, and the screen asks the batch print for `receivedTagCopies(quantity)` (`lib/labels/tagCopies.ts`): a whole number is a count, one tag per piece, at most ten per line; a fractional quantity is a length (a part roll), one item, one tag. The lines go in requests of at most 50, the batch route's limit (`printReceivedTags`, `lib/labels/receivedTagPrint.ts`); until 2026-11-21 they went in one, so a receipt of more than 50 tagged lines printed none. A line left with pieces to tag is named in a notice saying how many are still to print from the product's page, which stays on the screen until the receiver dismisses it (`TagsOwedNotice.tsx`; until 2026-11-21 it was a toast that closed after three seconds). From #127 until 2026-11-21 the screen asked for the quantity itself, so a line of more than ten, or a part roll, printed no tags at all. See `docs/domains/printing.md` "How many tags all at once prints" and "How all at once sends them", and the owner questions there (whole-number lengths, and printing past ten).

**An item whose category keeps no stock is received as a record only** (GAP-21,
since 2026-11-02; owner's choice). A service, fee or supplies line on a PO
counts toward its line when received, so the PO closes, but nothing goes into
stock: the receipt carries `ReceivingRecord.intoStock` false, no place, no
landed cost (its product has no stock to average over) and no tag. The Receive
PO screen's message and the handheld's confirmation name each such line
("Recorded only: Assembly isn't stocked: its category, Services, doesn't track
inventory."). Taking it back takes nothing out of stock. See
`docs/domains/inventory.md` "What isn't stocked".

## Vendor lead time (since 2026-10-17)

`Vendor.leadTimeDays` is the vendor's standard lead time, in days from order to
arrival. Set it on Inventory -> Vendors (the Edit modal; the list shows it as a
column), which saves through `PATCH /api/vendors/[id]` (`catalog.pricing`, held
by Buyer). The PATCH whitelist lives in `lib/vendorPatch.ts`: pricing defaults,
contact details and lead time. The vendor NAME stays out -- importers find a
vendor by name, so a rename would make the next import create a second one.

- A **native special-order PO** (raised as a DRAFT on the order's first payment,
  `lib/paymentService.ts` `onPaymentReceived`) takes `expectedDelivery = order
  date + lead time` (`lib/vendorLeadTime.ts` `expectedArrival`).
- **Unknown stays unknown.** A vendor with no lead time gives its PO no date --
  the Delivery Planner's "No ESD" row, the one a buyer chases. No default lead
  time is ever assumed (DECISIONS 24).
- **Imported POs keep the date the vendor's file gave**; lead time is not
  applied to them.

Tested by `__tests__/vendorLeadTime.test.ts` and
`__tests__/integration/specialOrderLeadTime.integration.test.ts`.

## Stock POs written by hand (GAP-01, since 2026-10-30)

A buyer writes a purchase order for stock on Purchasing -> Purchase Orders ->
New purchase order (`/app/purchasing/orders/new`): vendor, where it ships,
expected date, notes, and lines picked from what that vendor sells us. It is
created as a DRAFT. All of it lives in `lib/purchasing/stockPurchaseOrder.ts`,
one function per act, each called by its route:

| Act | Route | Key |
|---|---|---|
| Create | `POST /api/purchasing/orders` | `purchasing.write` |
| Change | `PUT /api/purchasing/orders/[id]/edit` | `purchasing.write` |
| Duplicate | `POST /api/purchasing/orders/[id]/duplicate` | `purchasing.write` |
| Print | `GET /api/purchasing/orders/[id]/pdf` | `purchasing.read` |
| Email to the vendor | `POST /api/purchasing/orders/[id]/email` | `purchasing.write` |
| The editor's product picker | `GET /api/purchasing/vendor-products` | `purchasing.write` |

- **Lines are what the vendor sells us.** A line names a catalog product whose
  own vendor is the PO's vendor, or that lists the PO's vendor among its other
  vendors (GAP-22, section below); anything else is refused with the product's
  name. One rule decides it, `buyingTerms`
  (`lib/purchasing/productSourcesShared.ts`), asked by the picker, by saving a
  PO and by duplicating one. The picker offers only active, non-discontinued
  products.
  Staff mark a product discontinued in its edit form (`isDiscontinued` on
  `PATCH /api/products/[id]`, since 2026-11-01, GAP-16); before that only the POS
  import set it. What is on hand still sells.
  The name is copied from the product onto the line, and the part number is
  the one this vendor knows it by: the product's own number from its own
  vendor, the other vendor's item number from another (the product's own when
  that vendor has none).
- **Ship to** is `PurchaseOrder.shipToLocationId`, an open store or warehouse
  (migration `20261030140000_stock_purchase_orders`). It is printed on the PO,
  and the Receive screen starts on that store. Special-order and imported POs
  have none.
- **Expected date** starts at today plus the vendor's lead time
  (`lib/vendorLeadTime.ts`, the same rule special orders use) and the buyer may
  change or clear it. Unknown stays unknown.
- **A PO can be changed until anything is received against it**, in DRAFT,
  SUBMITTED or CONFIRMED (`poEditProblem`, `lib/purchasing/purchaseOrderShared.ts`,
  shared by the editor and the server). The change rechecks receipts inside its
  transaction. The editor sends the PO's whole set of lines: a line left out is
  removed. Only receiving records point at a PO line, and none exist by then.
  A vendor return is not changed here. A line raised for a customer's order
  (`orderLineItemId` set) keeps its product and quantity and can't be removed;
  only its cost moves.
- **Duplicate** makes a new draft with the vendor, ship-to, notes and lines at
  the costs they had, and a fresh expected date from lead time. Zero-quantity
  lines are cancelled lines and are left behind (rule 31). A line with no
  catalog product, or whose product this vendor no longer sells us, is left
  behind and named in the answer. A duplicate of a special-order PO is a stock
  PO: no sales order, no linked lines.
- **Cost follows "View cost"** (strip, never deny). A writer without
  `catalog.cost` still writes POs. A new line takes what the item costs from
  this vendor (`buyingTerms`: the product's `baseCost` from its own vendor,
  another vendor's cost from that vendor, falling back to `baseCost`), a line
  already on the PO keeps its own, and any cost sent is ignored. The PDF
  that writer prints or emails carries quantities and no prices.
- **Numbering.** `lib/purchasing/poNumber.ts` is the one numberer: `PO-YYMMDD-NNN`
  by business day, used by the special-order draft (`lib/paymentService.ts`)
  and stock POs alike, so the two share one daily sequence. Two POs raised at
  once may read the same next number; the unique index refuses the second, and
  it is renumbered (up to five tries) instead of failing.
- **The PDF** (`lib/purchasing/purchaseOrderPdf.ts`, pure jsPDF, loaded by
  `purchaseOrderDocument.ts`) carries:
  - the store's name and theme colours (AppSettings), like the invoice PDF;
  - the PO number, date and expected date;
  - the vendor's address, phone and our account number with it;
  - the Ship To store's address;
  - payment and freight terms;
  - the live lines (zero-quantity lines left off), the total and the notes.

  The logo is not drawn.
- **Email** attaches that same PDF. It goes to the address the buyer
  confirms, prefilled with `Vendor.email`, else the primary contact's. It goes
  through the email queue and is tried at once (`deliverQueuedEmail`,
  `docs/domains/email.md`). Sent: a DRAFT becomes SUBMITTED, and a PO further
  along keeps its status. Failed: 502, the email stays queued with its PDF, and
  the status is unchanged. SMTP not configured: 409, and nothing is queued. A
  cancelled PO is not sent.

**Who opens what.**

- The PO list and detail pages are on `purchasing.read`, the key their routes
  were already on. They had been held to MANAGER/ADMIN/WAREHOUSE, which kept
  Buyers out of their own POs.
- The detail route's GET is `purchasing.read`. Its PUT (status,
  acknowledgement, dates, notes) is `purchasing.receive` or `purchasing.write`.
- The Receive page is `purchasing.receive`, the key its receive route is on.
  It was `purchasing.write`, which kept out the warehouse.
- Needs Ordering and Receiving Records are `purchasing.receive` (since
  2026-11), the key their data routes (`/api/purchasing/needs-ordering`,
  `/api/purchasing/receiving`) were already on. They had been
  MANAGER/ADMIN/WAREHOUSE role lists; the key adds the General Manager and the
  Buyer. The hub's `purchasing.read` was not used: it would let Department
  Head, Data Entry and Designer open pages whose routes refuse them. Needs
  Ordering's Create PO posts to `/api/sales/orders/[id]/create-po`, which is
  `sales.write`, so a Buyer or the warehouse sees the queue but cannot raise
  the PO from it. Whether that route should also take `purchasing.write` is an
  owner question. Pages tested by
  `__tests__/integration/inventoryPurchasingGates.integration.test.ts`.
- Import Order and Import Apparel PO are `purchasing.receive` (since 2026-11),
  the key of their preview step (`/api/purchasing/preview-nuorder`,
  `/api/purchasing/preview-zsupply`). They had been MANAGER/ADMIN/WAREHOUSE role
  lists; the key adds the General Manager and the Buyer. Each step keeps its own
  key: the NuORDER import `purchasing.write`, the Z Supply and wholesale CSV
  imports `admin.data`, and the department and category lists `catalog.write`.
  So Data Entry still cannot open them, and only the Administrator and the
  Owner complete every import; which single key importing should take is an
  owner question. Pages tested by
  `__tests__/integration/catalogAdminGates.integration.test.ts`.
- A vendor's contacts (`/api/vendors/[id]/contacts`, shown in the Vendors
  list's detail modal) are read on `purchasing.read` or `catalog.write`, and
  adding or removing one takes `catalog.write` (since 2026-11). It was a
  DESIGNER/MANAGER/ADMIN/WAREHOUSE role list, so Designers and Warehouse still
  read contacts but no longer add or remove them, and Buyers, Data Entry,
  Department Heads and General Managers gain both. Tested by
  `__tests__/integration/catalogAdminGates.integration.test.ts`.

Tested by `__tests__/integration/stockPurchaseOrders.integration.test.ts`. It
calls the real routes through their real gates, and email goes over a real
SMTP conversation to a sink on localhost. Also tested by
`__tests__/lib/purchasing/purchaseOrderShared.test.ts` and
`__tests__/purchaseOrderPdf.test.ts`, both of which read the PDF back through a
text extractor.

**Not built (ROADMAP GAP-01):**

- apparel size/colour variants on a hand-written line;
- a logo on the PDF;
- a vendor-facing confirmation link.

## A purchase order as an EDI file (since 2026-11-28)

A vendor that trades by EDI can be sent the PO as an X12 850 file, and its acknowledgment (855) read back in to confirm the PO, from an **EDI** section on the PO's page. It is a second format for the same two steps this runbook already describes (send, acknowledge), not a separate flow. Everything about it is in `docs/domains/edi.md`. What touches this runbook's ground:

- **Confirming a PO has one rule in two places.** `confirmProblem` (`lib/purchasing/purchaseOrderShared.ts`): a PO is Confirmed only with the vendor's own order number. The PO screen's route (`orders/[id].ts` PUT, "Mark Acknowledged") and an acknowledgment read from a vendor's file both ask it (rule 42).
- **A vendor's file can confirm a Draft.** By hand the route moves Draft → Submitted → Confirmed. An acknowledgment from the vendor is itself the proof the order reached them, so it confirms from Draft, Submitted or Confirmed (`ACKNOWLEDGEABLE_PO_STATUSES`), and never a PO that is received, closed or cancelled.
- **Writing the file changes no status.** Unlike the email, which marks a draft Submitted when it goes, a saved file has not reached anyone; the buyer presses Submit to Vendor.
- The PO page reads `purchasing.receive` as well as `purchasing.write` now (`orders/[id]/page.tsx`, `canAcknowledge`): either may read a vendor's file in, as either may record an acknowledgment by hand.

## Landed cost and receiving corrections (GAP-02, since 2026-10-30)

**Landed cost** (owner's decision, `docs/DECISIONS.md` 26).

- **The product's cost.** Each product keeps an average landed cost
  (`Product.landedCost`). It values stock, and it is the cost a new sale takes.
  `baseCost` stays the vendor's price, which retail is figured from and a PO
  orders at.
- **Charges.** A PO carries charges (`PurchaseOrderCharge`: freight, duty,
  crating), each split across the PO's lines by value, by quantity or by cubic
  volume. The split is the store's choice in Settings > Landed cost (by value
  unless set otherwise), and a buyer can pick another for one charge.
- **The arithmetic** is in `lib/purchasing/landedCostShared.ts`, pure and
  shared with the screen. The book-keeping is in `lib/purchasing/landedCost.ts`.

- **A line's landed unit cost** is its unit cost plus its charges per unit.
  - Charges split to the cent, and the shares sum to the charge exactly.
  - A zero-quantity line (rule 31) takes no share, and nor does a line with no
    catalog product (it isn't stock).
  - Volume is the product's `cubicFeet`, else width (or length) × depth × height
    in inches over 1,728. A volume charge on a line with neither is refused,
    naming the product. If such a line is added later, that charge is spread by
    value rather than holding up a receipt.
- **A receipt** (`lib/purchasing/receivePurchaseOrder.ts`) brings its units
  into the product's average at the line's landed unit cost. The average is
  taken over what was on hand, which stood at the landed cost (or `baseCost`
  until the product had one). It records that cost on the receipt
  (`ReceivingRecord.landedUnitCost`) and the place the units landed
  (`destinationStockLocationId`). A line with no unit cost moves no average.
- **A charge added or removed after goods arrived** moves each receipt to the
  new landed unit cost. The difference lands on the product's average over
  what is on hand now. Whatever falls on stock already gone has nothing to land
  on: the route answers it as `unabsorbed`, and the screen says so.
- **Stock value and a new sale's cost** read one rule, `productCost`: the
  landed cost, else `baseCost`. In SQL it is `productCostSql` (inventory
  health), and the count reports use `countUnitValue`, which falls back to half
  of retail. See `docs/domains/sales-orders.md` for the sale's side.
- **Who.**
  - Charges are added and removed on the PO screen by "Write purchase orders"
    holders who also hold "View cost". A charge is nothing but cost, so a
    writer without View cost gets a 403.
  - The PO screen shows charges and landed cost to View cost holders only.
  - A cancelled PO or a vendor return takes no charges.
  - Routes: `POST /api/purchasing/orders/[id]/charges` and
    `DELETE .../charges/[chargeId]`.

**Taking a receipt back** (`lib/purchasing/unreceive.ts`,
`POST /api/purchasing/receiving/[id]/unreceive`, "Adjust inventory") is for
goods booked in that never came, or came short.

- **Which units go.** They leave stock from the place they landed (recorded
  since GAP-02; before that, the store's receiving or quarantine place by the
  receipt's condition). Free units go first, then units committed there to the
  order the PO line was raised for, so an order keeps its goods as long as it
  can. Units that have since moved or sold are not taken from elsewhere: the
  correction is refused (409) with how many are still there.
- **The books.** The movement's reason is `UNRECEIVE`, with the actor and the
  PO. The product's average loses the units at the landed cost they came in
  at, unless nothing would be left or later moves make that go below zero; then
  the average stands.
- **The receipt and the PO.** The receipt shrinks, or is deleted when nothing is
  left of it. The PO's status is worked out again
  (`correctedReceiptStatus`): with nothing received any more it goes back to
  Confirmed. A short-closed or cancelled PO keeps its status.
- **Imported receipts** (the POS import's GIP/POR) are not taken back here; a
  count corrects them.

**Special-order PO lines name their order lines.** The draft PO raised on an
order's first payment (`lib/paymentService.ts` `onPaymentReceived`) now sets
each line's `orderLineItemId`, as imported POs could.

- Its goods arrive committed to that line while it is active, and free once
  the customer's line is cancelled (`receiptOrderId`).
- The PO editor keeps such a line's product and quantity (GAP-01).

Tested by `__tests__/integration/landedCost.integration.test.ts` (real routes
through their gates), `__tests__/lib/purchasing/landedCostShared.test.ts` and
`receiptStatus.test.ts`. The sale's side is in
`cartPricingEndToEnd.integration.test.ts`, and the count reports' side in
`viewCostInventory.integration.test.ts`.

## The purchase journal (receiving logs, since 2026-12-11)

The owner's decision, 2026-12-11 (`docs/DECISIONS.md` 64): the purchase
journal is the receiving logs, each matched to the vendor's invoice.

- **A receiving log (RL) is one delivery.** Whatever one call to
  `receivePurchaseOrder` takes in shares one `ReceivingLog`, opened by its
  first receipt (`openReceivingLog`, `lib/purchasing/purchaseJournal.ts`), so a
  call that receives nothing leaves no empty RL. The Receive PO screen and the
  handheld both answer with it (`receivingLog: { id, number }`). Its number is
  `RL` and its id, six digits at least (`rlNumber`,
  `lib/purchasing/purchaseJournalShared.ts`), so there is no number to store or
  collide. Imported receipts (the POS import's GIP/POR) have none.
- **The invoice is entered on the RL.** `PUT
  /api/purchasing/receiving-logs/[id]/invoice` takes the invoice number or a
  reference (such as how it was paid, 60 characters at most), its date, and its
  freight (`parseInvoiceMatch`). It takes "Write purchase orders" and "View
  cost", as a landed charge does. The RL row is locked for the transaction.
  `ReceivingRecord.invoiceNumber` was dropped in the same migration: nothing
  wrote it, and the RL is the invoice's one home.
- **Entering it writes the RL's journal** (`writePurchaseJournal`), a
  `PURCHASING` `JournalEntry` numbered `PJ-<RL>`, dated the invoice's day (a day
  marker, as a sales journal's is), linked by `JournalEntry.receivingLogId`
  (unique). One line per account (`buildPurchaseJournal`, pure):
  - each account group's goods, at quantity times the receipt's landed unit cost
    (else the PO line's unit cost), summed per inventory account and rounded
    once, debited to the group's inventory account. Stocked, unstocked and
    drop-shipped lines alike: the sales journal takes them out of the same
    account whatever their stock (`lib/journalEntry.ts`);
  - the invoice's freight, debited to the `INVENTORY_TRANSACTIONS` / `Freight`
    mapping. It never lands on the goods' cost: a PO charge is what does, and it
    is already in the goods' line;
  - the total, credited to `INVENTORY_TRANSACTIONS` / `Accounts Payable`.
- **Refused, never booked to no account** (rule 63): a receipt whose product
  has no account group, or whose group has no inventory account, is named; an
  unmapped payable refuses any invoice, an unmapped freight account any invoice
  with freight. Both mappings are inserted unmapped by migration
  `20261211120000_receiving_logs_and_purchase_journal`. A delivery with no cost
  at all writes no journal.
- **A draft follows the delivery; a posted journal locks it.** Every path that
  changes what an RL is worth calls `writePurchaseJournal` in its own
  transaction (rule 42): entering the invoice again, taking a receipt back
  (`settleReceivingLog`, which also removes an RL left with no receipts and no
  invoice), and a landed charge added or removed (`rewriteJournalsForReceipts`
  from `respreadReceipts`). A `DRAFT` journal is rewritten; a posted or
  exported one throws a 409, and the whole change rolls back. Proven: with the
  lock disabled, the two "once posted" tests in
  `purchaseJournal.integration.test.ts` fail.
- **The screen** is Setup › Purchase Journal
  (`/app/admin/accounting/purchase-journal`, "View accounting", as Journal
  Entries is). Awaiting invoice lists RLs with receipts and no invoice, oldest
  first; Journal lists the RLs whose invoices are dated in a range, one row per
  account. Data: `GET /api/accounting/purchase-journal?view=awaiting|journal`.
- **Posting and the file.** `POST /api/accounting/purchase-journal/post`
  ("Post journals") posts every draft in a range of invoice dates through
  `transitionJournalEntry`, which checks each one's lines balance. `GET
  .../export` ("View accounting") writes the posted ones only, as tab-separated
  text in the vendor-bill import layout (`vendorBillRows`): vendor, two blanks,
  invoice date (MM/DD/YYYY), invoice or reference, `RL# <number>`, a blank,
  account code, signed amount; one row per account, the payable left out, since
  the bill is what is owed. `X-Drafts-Left-Out` says how many drafts the range
  held, and each export writes a `DATA_EXPORTED` audit row. The payable lives in
  the store's accounting system.
- **The demo** groups its seeded receipts into RLs, enters most invoices (some
  with freight, some "Paid by card"), leaves the newest few awaiting, sends one
  unit back to a vendor, and posts journals older than a fortnight
  (`prisma/seed/demo/purchaseJournal.ts`).

Tested by `__tests__/integration/purchaseJournal.integration.test.ts` (real
routes and gates) and `__tests__/lib/purchasing/purchaseJournalShared.test.ts`.

## Returns to the vendor (since 2026-12-11)

A return is a negative PO and a negative RL (`lib/purchasing/vendorReturn.ts`,
`POST /api/purchasing/orders/[id]/return-to-vendor`, "Write purchase orders";
the PO screen's **Return to vendor**). In one transaction:

- The goods must be catalog products that keep stock, free (not committed to a
  sale) at the chosen place; otherwise it is refused with how many are there.
  A drop-shipped PO has nothing in stock to send back.
- A return PO to the same vendor (`isReturn`, `RECEIVED_FULL`, the vendor's RMA
  in `vendorReference`), one line per product at the original line's unit cost,
  numbered by `nextPoNumber`; the route numbers it again if another PO took the
  number meanwhile.
- An RL with `isReturn` recorded on it (rule 60). Its receipts hold the units
  sent back as positive quantities, as the stock journal does; the RL says which
  way they went, and every amount the screens and the journal show is negative.
- The units leave stock now (`VENDOR_RETURN`), and their cost leaves the
  product's average at the unit cost (`averageOutReceipt`).

The vendor's credit memo is entered on the RL like an invoice; its journal
credits inventory (and freight) and debits payables. A return PO is not
received (`receivePurchaseOrder` refuses it), its receipts are not taken back
(`unreceive` refuses), and it takes no charges or edits, as before.

## An item bought from more than one vendor (GAP-22, since 2026-11-02)

The owner, 2026-11-01: the store doesn't tell a brand from the company it buys
through ("my buyers do not even know what a distributor is"), so "an item could
have multiple vendors", and "a po is always linked to a single source", which
may be a brand or a company selling several (`docs/DECISIONS.md` 31).

- **The item's own vendor** (`Product.vendorId`) is unchanged: the vendor for
  pricing, the price books and every sales report that groups by vendor.
- **Its other vendors** are `ProductSource` rows (migration
  `20261102100000_product_sources`): the vendor, that vendor's number for the
  item, and its cost, each optional. One row per vendor per item (a unique
  key), never the item's own vendor (refused), cost zero or more and an item
  number never blank (CHECKs, mirrored in `prisma/testing/db-guards.sql`). The
  rows go with the item if it is deleted; a vendor with rows can't be deleted.
- **A PO has one vendor**, and may order an item from its own vendor or from
  any vendor listed on it. `buyingTerms` gives the number and cost to order
  under: the item's own from its own vendor; the other vendor's from that
  vendor, falling back to the item's where it has none.
- **The product screen** (`/app/inventory/products/[id]`) shows "Other vendors"
  to anyone who reads the catalog; anyone who edits it (`catalog.write`, the
  key the item's barcodes take) adds, changes and removes them. The page asks
  for that key beside its gate and hands the view `canEdit`.
- **Cost follows View cost** (strip, never deny): a catalog editor without it
  adds a vendor and its item number, and never sets or sees its cost.
- **The cost is stored exactly as entered.** It is written to Prisma as text:
  handed a JS number, Prisma stores 708.81 as 708.8099999999999 (ROADMAP,
  "Money in DECIMAL columns").
- **Removing a vendor from an item** leaves POs already written alone. A saved
  PO can't add the item from that vendor again, and duplicating one leaves
  the line behind and names it.

| Act | Route | Key |
|---|---|---|
| List an item's other vendors | `GET /api/products/[id]/sources` | `catalog.read` |
| Add one | `POST /api/products/[id]/sources` | `catalog.write` |
| Change its number or cost | `PATCH /api/products/[id]/sources/[sourceId]` | `catalog.write` |
| Remove it | `DELETE /api/products/[id]/sources/[sourceId]` | `catalog.write` |

Files: `lib/purchasing/productSources.ts` (the list),
`productSourcesShared.ts` (`buyingTerms`, the shared types),
`app/(dashboard)/app/inventory/products/[id]/OtherVendorsSection.tsx`.

**Not changed by this, on purpose or still open:**

- **Special-order POs** are still raised to each item's own vendor
  (`lib/paymentService.ts` groups a paid order's lines by `Product.vendorId`).
  Choosing another vendor for a special order is not built.
- **Buyer drafts** are unchanged: a draft item carries its own vendor, which
  the buyer sets, so a draft for another vendor isn't blocked by this.
- **Reports** that group POs by vendor group by the PO's vendor, so a PO to
  another vendor counts under that vendor, as it should.

Tested by `__tests__/integration/productSources.integration.test.ts` (real
routes, real gates, real database).

## Reorder points and low stock (GAP-14, since 2026-11-04)

A store says how many of a product to keep at each store or warehouse, and Holt
says what has fallen below that. DECISIONS 41.

- **The level.** `ReorderPoint`, one per product per store: `minQuantity` ("keep at
  least") and an optional `orderQuantity` ("order at least", a carton or a vendor's
  minimum). Set on the product page under **Keep in stock**
  (`/api/products/[id]/reorder-points`, `purchasing.write`; anyone who can read the
  catalog sees them). No row means no level. An item whose category keeps no stock
  can't have one (GAP-21).
- **What's low** (`lib/purchasing/lowStock.ts`, `lowStockShared.ts shortfall`): free
  stock plus what's on order is below the level. Which rows count:
  - **Free stock** is `freePositionWhere`, what the register and the allocator call
    free: not committed to an order, set aside or on display.
  - **On order** is what's left to come on stock POs shipping to this store: SUBMITTED,
    CONFIRMED or RECEIVED_PARTIAL. A line ordered for a customer doesn't count, nor
    does a PO for a sale or a return to the vendor, since that stock is spoken for. A
    PO with no ship-to counts at no store. The lines and what's left on each (never
    below zero) are `lib/purchasing/stockOnOrder.ts`, which the Buyers Report counts
    too, drafts in.
  - **On a draft** doesn't count toward the level: nothing has been ordered. So the
    item stays listed until the PO goes, but what the draft covers isn't suggested
    again.
  - **Left out:** a discontinued or inactive item, one that keeps no stock, and a closed
    store. The level stays, and comes back with them.
- **What to order** is what it takes to get back to the level, less what's on a draft,
  and at least `orderQuantity` if anything is needed.
- **Purchasing › Low Stock** (`/app/purchasing/low-stock`, `purchasing.read`) lists them
  by store, furthest below first. Whoever holds `purchasing.write` can tick lines,
  change the quantities, and add them to draft POs. That goes through
  `POST /api/scan/order` (`saveScannedOrder`), the same filing a reorder scanned on the
  floor gets: each vendor's open draft for the store, or a new one. Each store is its
  own request, since a PO has one ship-to.
- **The daily alert** (`lib/purchasing/lowStockAlert.ts`). Settings › Low stock alert
  names who gets it and at what hour of the store's day (`AppSettings.lowStockAlertEmails`,
  `lowStockAlertHour`); it's off until both are set. The email-queue cron asks on each
  run, so it goes in the first run after the hour, once a store day
  (`lowStockAlertedOn`, claimed in one transaction with the emails), and not at all on a
  day when nothing is low. An email lists up to 100; the screen has them all.

The Buyers report's "running low" is a different question: fast sellers with under two
weeks of supply, from sales. A reorder point is a level the store chose.

Not built: setting levels in bulk (a level is set one product at a time), a level
suggested from sales, and a level across all stores together.

**Tests:** `__tests__/integration/lowStock.integration.test.ts`,
`__tests__/lib/purchasing/lowStockShared.test.ts`.

## A reorder scanned on the handheld (GAP-19, since 2026-11-02)

A buyer walks the floor with a scanner and scans what to reorder (Scanner ->
Order stock, `/app/scan/order`). The owner's design (`docs/DECISIONS.md` 33):
one draft PO per vendor, added to the vendor's open draft when there is one.

- **A scan** (`GET /api/scan/order?code=`) reads the code itself through
  `resolveScan` rather than asking `/api/scan/resolve`, so a role that writes POs
  without reading inventory can use the page. It answers the item and the
  vendors it can be ordered from, its own first, then the others it lists, each
  at that vendor's number (`buyingTerms`). It refuses a discontinued or inactive
  item, the same products the desk's picker leaves out
  (`pages/api/purchasing/vendor-products.ts`), a place, and a code that is
  nothing.
- **The page** adds one per scan; the number on a line can be typed, for a roll
  ordered by the yard. An item with other vendors has a vendor choice on its
  line. No cost is shown or sent.
- **Saving** (`POST /api/scan/order`, `lib/purchasing/scannedOrder.ts`) groups
  the lines by vendor, and an item scanned twice orders the sum. Each vendor's
  lines go on its **newest open draft shipping to the scanner's store**: a DRAFT,
  not a vendor return, not for a sales order, with nothing received against it,
  locked and read again before it is changed. An item already on it adds to its
  line, which keeps its cost; a line raised for a customer's order and a
  cancelled (zero) line are never added to. With no such draft, a new one is
  made: ship-to the store, expected date from the vendor's lead time
  (`lib/vendorLeadTime.ts`), numbered by `nextPoNumber`.
- **Every line goes through `resolvePoLines`**, the checks the desk's PO editor
  gets: the vendor must sell us the item (its own, or listed on it, GAP-22), and
  a new line costs what the item costs from that vendor.
- **Done once per action key** (`withAction`, kind `ORDER`): a resend gets the
  first answer and adds nothing twice. A new draft is numbered inside that
  transaction, so a number taken by a PO saved at the same moment runs the whole
  action again (up to five times), as `createNumberedPurchaseOrder` does for one
  insert.
- **The buyer sends it from the desk.** The answer links each draft's PO page,
  where it is reviewed, printed and emailed like any draft.
- **Key:** `purchasing.write` for the page, the scan and the save, the key a PO
  written at the desk takes. Classified in `lib/auth/pagePermissions.ts`.

**Not built, or open:**

- The PO save accepts a discontinued or inactive product sent to it directly.
  Only the pickers (the desk's and the handheld's) leave such a product out, and
  the desk's editor test adds one through the save on purpose. Whether a store
  may make one last order of a discontinued item is the owner's call (ROADMAP
  GAP-19).
- No stock or on-order figure is shown while scanning; Look up shows where an
  item is.

Tested by `__tests__/integration/scanOrder.integration.test.ts`, which goes
through the real route and permission gate.

## Drop ship (GAP-20, DECISIONS 55, since 2026-11-10)

Source read: `lib/purchasing/dropShip.ts`, `stockPurchaseOrder.ts` (`editPurchaseOrder`, `loadPoForEditor`),
`receivePurchaseOrder.ts`, `unreceive.ts`, `lib/fulfilment/handover.ts` (`deliverDropShipped`),
`lib/inventory/orderInventorySync.ts`, `purchaseOrderDocument.ts`.

A vendor that ships straight to the customer (`Vendor.dropShips`, the checkbox on the vendor's details) can be sent
a sale's PO with the customer's address as ship-to (`PurchaseOrder.dropShipAddressId`, never set with
`shipToLocationId`).

- **Choosing it.** The PO editor's Ship to offers "The customer (drop ship)" for that vendor. `dropShipTarget` refuses,
  with the reason under the field: every line has to be for one sale, the sale can't be cancelled, and the customer
  needs an address. It uses the sale's delivery address, or else the customer's first, as dispatch does. A new PO
  can't be drop shipped, since it has no sale (`parseNewPo`).
- **What the vendor gets.** The PDF and email print the customer's name with "(drop ship)", their address and phone
  as Ship to. The PO's page shows "Drop ship to".
- **Stock.** A line on a drop-ship PO holds no store stock (`dropShipped` in `getActiveOrderLines`), and switching a PO
  to drop ship or back resyncs its sale, giving back or taking a store piece.
- **Receiving it** (owner, 2026-11-10: "once received we assume the customer has it"):
  - Each line is recorded with `intoStock` false: no stock, no average cost, no landed cost, no tag.
  - `deliverDropShipped` then marks those sale lines fulfilled. When that's the last of the sale, it's the handover
    (`OrderHandover.method` DROP_SHIP), the same one a delivery records. The sale keeps its own delivery method.
    Revenue waits for the sale's invoice, as after any handover: `markHandedOver` creates none.
  - The change log gets `DROP_SHIPPED`, naming the lines.
  - A sale's other lines stay with the store, to be delivered as usual.
- **It can't be undone by taking the receipt back** (`unreceive`), since that would leave the lines delivered with
  nothing behind them. Undo the handover on the sale instead.
- **Keeping the piece** when the sale is cancelled after the vendor acknowledged (DECISIONS 51) brings it to the store:
  `keepPoAsStock` clears the drop-ship address. Tell the vendor the new address.
- **An address a PO ships to can't be deleted** (`addressInUseProblem`, and `onDelete: Restrict` behind it).

Not done:

- **Holt doesn't tell the vendor about a change of ship-to** after the PO was sent. The same is true of any edit.
- **The journal still credits Inventory** for a drop-shipped line, at the line's cost, though nothing was ever stocked.
  `journalEntry.ts` books cost of goods and Inventory from each line's cost whatever stock did, as it already does for
  an unstocked item.

Tested in `__tests__/integration/dropShip.integration.test.ts`.

## Consignment PO Integration

When a consignment vendor's PO (`Vendor.isConsignment`) transitions to RECEIVED_FULL, the import runner auto-creates a `ConsignmentPaymentBatch` and marks matching ConsignmentItems as PAID. See `docs/domains/consignment.md` for matching rules.

## Expected Delivery Dates

The `<Org>_Inbound_Items` report provides ESD (`Expecteddate`). The `runInboundItemsImport` runner stores this as `PurchaseOrder.expectedDelivery`. The `Inbound_Items` report does NOT have ESD.

A PO's dates are two kinds (2026-12-29). Its **order date** is a moment: a PO made in Holt holds when it was made, and a day from an import or a vendor's document is stored as the instant that day began in the store's zone, so a report reads it on the store's clock (`businessDayKey`). Its **expected delivery, estimated ship and acknowledgement dates** hold only a day, at UTC midnight: the editor writes `T00:00:00Z` (`stockPurchaseOrder.ts` `asDate`), the POS import uses `posCalendarDay`, and a reader takes the day back with `dbDateToDayKey`. Open Orders calls a PO late once the store's today is past its expected day, not from the evening before. The two vendor-document importers (`import-nuorder.ts`, `import-zsupply.ts`) read a document's day with `vendorDocumentDay` (`lib/purchasing/importedPurchaseOrder.ts`: `1/5/26`, `1/5/2026`, `Jan 5, 2026`), where they built the server's local midnight before. Still reading an expected date in the browser's zone: the Inbound dashboard and the Delivery Planner (ROADMAP, "A sale's day").

## Invoice Import and Order Rewrites

The invoice import (`runInvoicesImport`) links invoices to sales orders by matching the Invoice Memo field to an order number. Because the POS uses the base order number in the Memo (e.g., `SO-10008`) even when the active order is a rewrite (`SO-10008 - A`), the import tries rewrite suffixes in reverse order (`- D`, `- C`, `- B`, `- A`) before falling back to the base order. This ensures invoices link to the latest active version of the order.

**Bulk reimport**: A one-time invoice reimport (a multi-file historical reimport) was performed in April 2026 using `scripts/reimport-invoices-direct.js`. This script found the orders the original import had missed via rewrite matching.

## Warehouse Inbound Dashboard

`/app/warehouse/inbound` provides a month/week drill-down view of incoming POs with clickable summary cards and filters for stock type, customer, vendor, and department. Uses the same PO data but presents it in an operations-focused layout for warehouse staff.

## Import form fields

`import-nuorder.ts` and `import-zsupply.ts` read their multipart fields with
`pickFormFields(rawFields, FIELD_NAMES)` (`lib/importFormFields.ts`): only the
named fields, via `Object.hasOwn`, each flattened to one string (`""` when
absent). Copying every client-chosen field name into an object let a field
named `constructor` shadow the object's members (CodeQL
js/remote-property-injection, 2026-10-15). A new import route lists its
fields the same way.

## Parser warnings on the apparel PO import (2026-11-21)

`/app/purchasing/import-apparel` (`ImportApparelView.tsx`) previews a NuORDER or Z Supply
PDF through `preview-nuorder.ts` and `preview-zsupply.ts`, which now return the parser's
`warnings`, and lists them above the items: a line cut at 1000 characters, an amount that
overflowed and read as 0, a Z Supply item left out because its pack count or price overflowed
(`lib/pricing/parseBoundary.ts`; pricing-catalog.md, "Adding a New Vendor" step 6).

`import-nuorder.ts` and `import-zsupply.ts` parse the file again and write the PO in the same
request, as read: an amount that overflowed is written at $0, and an item left out is not
written. They return the same warnings with the result, and the page shows them again under it.
Whether a warning should refuse the import is the owner's open question.

When the parse reads no item at all, `preview-nuorder.ts`, `import-nuorder.ts` and
`import-zsupply.ts` answer 400 "No line items found in PDF" with the parser's `warnings` in the
body, since they are then the only account of why (an item past a cut line, every style left
out); the page lists them under the upload (`__tests__/orderUploadNoLines.test.ts`).
`preview-zsupply.ts` has no such refusal and returns its warnings with the empty preview.

## Importing a vendor's document again (2026-11-27)

`import-nuorder.ts` and `import-zsupply.ts` take the PO number from the document (the PO or
order number; the invoice number). `PurchaseOrder.poNumber` is unique across every vendor, so
a second import of a number meets the PO that already holds it.

**Before.** Each route deleted that PO's lines and the PO, then wrote a new one as `CONFIRMED`,
with no look at whose PO it was or what state it was in. What that did was decided by foreign
keys: freight and duty charges (`PurchaseOrderCharge`) and the buyer-draft link cascaded away;
service cases, service tasks and a consignment payment batch lost their link; a line ordered
for a customer's sale lost it with the line; the ship-to and sale link went with the row; a
cancelled PO came back confirmed. Another vendor's PO with the same number was replaced the
same way. Only a PO with receipts survived, because `ReceivingRecord` restricts the delete,
and the screen then said "Import failed".

**Now** (`lib/purchasing/importedPurchaseOrder.ts`, used by both routes):

- `importReplaceTarget(tx, poNumber, vendor)` runs first in the transaction. It returns the PO
  to replace, or null when the number is free, or throws `PurchaseOrderError` 409 naming the
  PO and the reason. The rule is `poReplaceProblem` (`purchaseOrderShared.ts`, pure): the
  document's own vendor; whatever `poEditProblem` allows (not a vendor return, nothing
  received, status `DRAFT`, `SUBMITTED` or `CONFIRMED`); not raised for a sale (`salesOrderId`,
  a drop-ship address, or any line with `orderLineItemId`); not a consignment payment's PO. It
  lists what is allowed, so a state nobody listed is refused.
- `writeImportedPo(tx, replaceId, po)` writes a new PO, or replaces the lines of the existing
  one **in place**: the row and its id stay, so charges, links, ship-to and creator stay. The
  header takes the document's dates and acknowledgement number and `CONFIRMED`; notes change
  only when the document carries some. Receipts are counted again at the write, as the PO
  editor does.
- The routes answer the 409 with the message; any other failure is still "Import failed".

`import-hd-proposal.ts` (sales-orders.md) had the same shape on a sale's lines and is guarded
in the same change.

**Every delete of an order, a PO or their lines is listed**, with its guard and why it is safe,
in `__tests__/fixtures/order-and-po-deletes.txt`; `__tests__/orderAndPoDeletes.test.ts` fails
on a delete that is not listed, a listed file that no longer deletes, and a guard that has left
its file (rule 65). Six files today: the PO editor, this writer, the delivery-fee line, quote
delete, quote line delete, and the proposal import.

Tested in `__tests__/integration/reimportsFailClosed.integration.test.ts`: replaced in place
with a charge, ship-to and note kept; refused when received against, another vendor's,
cancelled, or with a line ordered for a sale (each left as it was); the invoice route held to
the same rule.

Left open: both routes find or create the document's vendor before the transaction, so a
refused import of a new vendor's document can leave that vendor behind.

## Upload refusals (since 2026-11-21)

The four PDF routes (`preview-nuorder.ts`, `import-nuorder.ts`,
`preview-zsupply.ts`, `import-zsupply.ts`) parse with
`createSecureForm("PDF")` and refuse what the caller sent with a 4xx that
says so. The parser refuses by failing `parse()`, and the catch asks
`uploadRefusal(err, "PDF")` (`lib/secureUpload.ts`) first:

- A file over the PDF preset's size limit, or a second file: `413` ("The
  upload is larger than the 30 MB limit.", "Upload one file at a time.").
- An empty file: `400` "The file is empty."
- A body the parser can't read as a form, such as one cut off on its way:
  `400` "The upload couldn't be read. Send the file again."
- No file: `400` "Upload a .pdf file." (`noFileMessage("PDF")`). A file of a
  type the preset does not take lands here too, because the preset's filter
  drops it before it is written. The two imports' `parseForm` threw "No file
  uploaded" into the catch; it now returns the form with no file and the route
  answers before any work.

Until 2026-11-21 each of these but the previews' no-file 400 was a 500: the
NuOrder routes answered "Parse failed" or "Import failed", and the Z Supply
routes put the parser's own message (or the thrown "No file uploaded") in the
body. Every other failure stays a 500 with a fixed message, logged with
`logError`. Tested in `__tests__/uploadRefusal.test.ts`, which drives the
routes with real multipart bodies.

## The vendor an import names (GAP-22, since 2026-11-02)

The PO file imports find their vendor by the name the file carries through
`lib/vendors/vendorByName.ts`, ignoring case as before, so a vendor merged into
another (`docs/domains/vendors/common.md`, "Merging Duplicate Vendors") is found
under its old spelling rather than made again: `import-nuorder.ts` (the PDF's
vendor, else "Unknown Vendor"), `import-zsupply.ts` ("Z Supply"),
`import-wholesale-order.ts` (the CSV's vendor column or the default). The
wholesale-order import now makes one PO per vendor, not per spelling: two names
for one vendor in a file used to make two POs.

## Key Files

- `lib/importHelpers.ts` -- `derivePOStatus()`, `findProduct()`
- `lib/adapters/legacyPos/runners.ts` -- the PO-related runners (`runPurchaseOrdersImport`, `runReceivedItemsImport`, `runInboundItemsImport`, `runPOLineExportImport`)
- `lib/purchasing/receivePurchaseOrder.ts` -- goods in against a PO, one function for the Receive PO screen (`orders/[id]/receive.ts`) and the handheld (`pages/api/scan/receive.ts`, rule 42): the receiving records, the stock (`lib/inventory/receiving.ts`), and the PO status recalc (rule 39). A multi-box unit that arrives short of boxes is received as one unit into quarantine with a box note naming what is missing (`docs/domains/inventory.md` → "The handheld floor"). `ReceiveError` carries its status (404 for a PO that does not exist).
- `pages/api/purchasing/` -- PO CRUD, receiving endpoints. Native receiving (`orders/[id]/receive.ts`) adds stock through `lib/inventory/ledger.ts`, the single writer of `InventoryPosition` (see `docs/domains/inventory.md`). Until 2026-10-14 it wrote the user's email into `ReceivingRecord.receiverUserId`, a foreign key to `User.id`, so every native receipt failed; it now uses the session's user id.
- `pages/api/purchasing/orders/index.ts` -- the PO list, gated on `purchasing.read` ("View purchasing"); its totals go only to holders of "View cost" (`catalog.cost`). A service case does not use it: it finds a PO to link through `pages/api/service/purchase-order-lookup.ts`, which returns number and vendor only. Its POST creates a stock PO (`purchasing.write`, above)
- `lib/purchasing/stockPurchaseOrder.ts`, `purchaseOrderShared.ts`, `poNumber.ts`, `purchaseOrderDocument.ts`, `purchaseOrderPdf.ts` -- stock POs written by hand: create, change, duplicate, number, print and email (section above)
- `lib/edi/`, `pages/api/purchasing/edi/`, `pages/api/purchasing/orders/[id]/edi.ts`, `orders/[id]/EdiPanel.tsx` -- a PO as an EDI file and a vendor's file read back (`docs/domains/edi.md`)
- `lib/purchasing/landedCost.ts`, `landedCostShared.ts`, `unreceive.ts` -- landed charges, the average landed cost, and taking a receipt back (GAP-02, section above)
- `lib/purchasing/purchaseJournal.ts`, `purchaseJournalShared.ts`, `vendorReturn.ts`, `pages/api/purchasing/receiving-logs/`, `pages/api/accounting/purchase-journal/`, `orders/[id]/return-to-vendor.ts` -- receiving logs, the vendor invoice, the purchase journal and its file, and returns to the vendor (sections above)
- `app/(dashboard)/app/purchasing/orders/PurchaseOrderEditor.tsx` -- the New and Edit PO screen
- `lib/purchasing/productSources.ts`, `productSourcesShared.ts`, `pages/api/products/[id]/sources/` -- an item's other vendors and `buyingTerms`, the rule for what a PO's vendor may order (GAP-22, section above)
- `lib/purchasing/scannedOrder.ts`, `pages/api/scan/order.ts`, `app/(dashboard)/app/scan/order/` -- a reorder scanned on the handheld, filed on each vendor's open draft (GAP-19, section above)
- `pages/purchasing/` -- PO list, detail, receiving UI
- `app/(dashboard)/app/warehouse/inbound/InboundDashboardView.tsx` -- Warehouse inbound dashboard
- `scripts/reimport-invoices-direct.js` -- One-time invoice reimport with rewrite matching

## Verification Checklist

- [ ] `npm test -- importHelpers` passes
- [ ] PO imports handle column name variants (Porno/porno, Pono/pono)
- [ ] ReceivingRecords use compound unique key `[externalGipNo, externalPorNo]`
- [ ] Inbound items runner matches by `(purchaseOrderId, partNo)` when POR# unavailable
- [ ] Consignment-vendor PO receipt triggers consignment PAID sync

## Test Coverage

Covered: `derivePOStatus`, `classifyPOReceiptStatus` in `__tests__/legacyPosShared.test.ts`

Covered: `productSources.integration.test.ts` (an item's other vendors: the list, every refusal, View cost, the gates, the product page's `canEdit`, and the picker, saving and duplicating a PO through `buyingTerms`).

Covered: `handheldReceive.integration.test.ts` (the handheld receive through `receivePurchaseOrder`: whole units, box scans assembled, an incomplete set held in quarantine and completed later, a resend done once); `stockReceive.integration.test.ts` (where receipts land); `unstockedItems.integration.test.ts` (an item whose category keeps no stock received as a record only, taken back, and skipped by a landed charge).

Gaps: `findProduct()`, received items runner, inbound items runner (all need Prisma for integration tests)

## Buyer Drafts handoff

Buyer Drafts (`docs/domains/buyer-drafts.md`) is the pre-the POS ADMIN workbench where buyers compose items + POs before they exist in the POS. The handoff to this domain happens when:

1. Buyer marks a Buy as "submitted" → exports to a CSV
2. CSV imported into the POS to create the real POs
3. Next Daily POR Export comes back through `runPurchaseOrdersImport` → POs land in the Postgres `PurchaseOrder` table with real PON / POR numbers
4. `lib/buyerDraftRealPoLink.ts` matches the imported real PO back to the original `BuyerDraftPurchaseOrder` for traceability

Look at `buyer-drafts.md` for the pre-the POS side; this runbook covers everything that happens after the real PO is created in the POS.

## ESD (Expected Ship Date) as DateTime

Per CLAUDE.md gotcha + migration `20260513b_expected_ship_month_to_datetime`: `PurchaseOrder.expectedShipMonth` was previously a `YYYY-MM` string. Now a real `DateTime` (always set to the first of the month). Date arithmetic and range filters work correctly across the dispatch board, warehouse inbound dashboard, and buyer-drafts.

If you're touching ESD code, verify the DateTime semantics — string comparisons against the old format will silently misorder when crossing year boundaries.

## Auto-created products from imports

Per CLAUDE.md gotcha: `findProduct()` in `importHelpers.ts` accepts `{ autoCreate: true }`. When a part number on a PO line is not in the catalog, it creates a minimal `Product` row using CSV data (part number, name, vendor, cost). Used by all 5 import runners: sales, PO import, received items, inbound items, PO line export.

Side effect: auto-created products land with `department: null` (CLAUDE.md memory item — the gap the user noted as "should come from the POS 80% of the time"). Manual cleanup via the Categorize Products tool (per `docs/domains/tools.md`).

## Dispatch board interplay

Open POs feed the dispatch board (per `docs/domains/service-dispatch.md`). The `/dispatch/planner` view groups inbound POs by ESD week and shows the customer context. Pencil-in on the planner puts the order on a PLANNING run (a SCHEDULED delivery appointment and its stop, service-dispatch.md "Pencil-In Flow") and does not change the PO's status. The PO's status moves when its goods are received: on the PO's Receive page (`/app/purchasing/orders/[id]/receive`, reached from Receiving at `/app/purchasing/receiving`) or a handheld's Receive (`/app/scan/receive`), both through `lib/purchasing/receivePurchaseOrder.ts`, or by the import on a deployment that brings receipts over from its old system. Ready to Deliver's Days Waiting counts from the latest of those receipts (`ReceivingRecord.receivedDate`).

## Verification re-check (2026-05-20)

- 0-qty line exclusion in PO status recalc — documented ✓ (the 0-qty PO line receiving-status incident, CLAUDE.md rule 39)
- ESD as DateTime — documented ✓
- Buyer Drafts handoff — added in this refresh
- Auto-create products from imports — added in this refresh
- Dispatch board interplay — added in this refresh

## Temp POs — Postatus → status mapping (2026-05-21)

The the POS "Daily Quote Temp Purchase Orders" report (formerly named "Prior_Day_Temp_Items") emits rows with `Postatus = "Temporary"` representing POs that have been created but not yet finalized / submitted to a vendor. Two-part history:

1. **Pre-2026-05-21** — `runTempItemsImport` hardcoded `status: "CONFIRMED"` on insert, ignoring the POS's `Postatus` column. Mismatched the other 3 PO-creating runners which use `derivePOStatus`. The bug was latent: the runner had never executed (`AutoImportLog` shows 0 runs of `temp-items`) because the router regex was looking for the old filename. No production rows were ever miscategorized as a result.
2. **2026-05-21 fix** — `runTempItemsImport` now calls `derivePOStatus(row.Postatus)` like its 3 siblings. `PO_STATUS_MAP` gained a `temporary: "DRAFT"` entry. Temp POs landing in our DB are now distinguishable from real confirmed ones.

**Reports that filter by status need to understand DRAFT semantics**:

- Dispatch board / planner: DRAFT POs should NOT appear in "ready to receive" or "delivery imminent" surfaces — they're not yet vendor-committed
- Warehouse inbound dashboard: DRAFT POs may show in "future inbound" cards but should be visually distinct from CONFIRMED
- Buyer Drafts integration: a temp PO landing in DRAFT status is the POS-side signal that the buyer-draft workflow's "submitted" intent has been received but not yet finalized into a real CONFIRMED PO

The owner-facing decision for "is this temp PO actionable yet?" is the `status = CONFIRMED` filter that already applies to most operational surfaces. No code changes needed beyond the runner fix itself.

---
Last verified: 2026-12-28 (Low Stock's on order, against `lowStock.ts` and `stockOnOrder.ts`); 2026-12-12 (Dispatch board interplay); 2026-10-30 (stock POs by hand, landed cost and receipt corrections; sections before them 2026-05-21); "Parser warnings on the apparel PO import" and tags printed after a receipt 2026-11-21 against source
