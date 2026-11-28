# EDI with vendors

Owner, 2026-11-28: "we probably need to add edi capabilities too, I hate middlemen", and "it really should be trivial to get working if we can already submit and acknowledge POs". Holt already did both steps by hand: a purchase order is sent as a PDF by email (a draft becomes Submitted), and the vendor's acknowledgment is typed in (their number and dates, Submitted becomes Confirmed). **EDI here is a second format for those same two steps**, on the purchasing flow as it is (`docs/domains/purchasing.md`). There is no second source of truth.

**What is built (2026-11-28):** Holt writes a purchase order as an ANSI X12 850 file, reads a vendor's acknowledgment (855) and receipt (997) back in, writes the receipt for the vendor's own file, and keeps a row for every document either way. It reads and writes the format itself, so no translator or service bureau sits between the store and its vendor.

**What is not built:** moving the files. Nothing here sends a file to a vendor or fetches one. The buyer saves the file Holt writes and sends it the way the store and that vendor agreed (the vendor's portal, their SFTP, a VAN mailbox), and chooses the vendor's file from their computer to read it in. Automatic transport (SFTP first, AS2 where a vendor requires it) comes when a vendor to test it against is known. See "Not built" below.

**Not proven against any vendor.** The files follow the X12 4010 layouts and are tested against hand-written expected files, but no vendor's system has read one. Each vendor publishes its own guide, and a guide may ask for a segment or a code this common core does not send. That is found in a test exchange with the vendor, which is why every file is marked as a test file until the store turns a vendor Live.

## The documents

| X12 | What it is                                          | Direction                         | Module                         |
| --- | --------------------------------------------------- | --------------------------------- | ------------------------------ |
| 850 | Purchase order                                      | written                           | `lib/edi/purchaseOrder850.ts`  |
| 855 | Purchase order acknowledgment                       | read                              | `lib/edi/acknowledgment855.ts` |
| 997 | Receipt for a file ("it arrived and could be read") | written for theirs, read for ours | `lib/edi/functionalAck997.ts`  |

The format itself, envelopes and separators, is `lib/edi/x12.ts`. All four modules are pure: text or a plain object in, the other out. `lib/edi/ediDocuments.ts` is the only one that touches the database, and `lib/edi/ediShared.ts` holds what the screens and the server share (rule 7).

### The file (`x12.ts`)

- **Writing** (`writeX12`): one interchange holding one group. The ISA header is fixed-width (105 characters, then the terminator); fields are split by `*`, segments end with `~`, the component separator is `>`. No line breaks are written. Version 4010 (`ISA12` `00401`, `GS08` `004010`). The file's number goes in `ISA13`, `GS06` and their trailers; each document in the group is numbered `0001`, `0002`. `ISA15` is `T` for a test file, `P` for a live one. Empty fields at the end of a segment are left off. No field can carry `*`, `~` or `>`: free text goes through `x12Text` (plain ASCII, accents reduced to their letters, cut to the field's length), and the writer replaces the three characters with a space whatever built the segment.
- **Reading** (`readX12`): the separators are taken from the file's own header (the 4th character, and the 106th), so a file using other separators, a line break after each segment, or a line break as the terminator reads the same. A byte-order mark and blank space before `ISA` are dropped. It never throws. It answers a file, or its reasons in plain words. **A trailer that disagrees with what came before it refuses the file**: `SE01` (segment count), `SE02`, `GE01` (document count), `GE02`, `IEA01`, `IEA02`. A count that does not add up means the file was cut or changed on the way, and Holt does not guess past it. One interchange per file; a second `ISA` is refused with "Read them one at a time." Bounds: 200,000 characters (`EDI_MAX_CHARS`) and 5,000 segments.

### The purchase order (850)

`purchaseOrder850` writes the common core, from the same fields the PO's PDF prints:

| Segment                               | What it carries                                                                                                               |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `BEG*00*SA` (or `DS` for a drop ship) | original order, our PO number, the day it was written (the store's own calendar day)                                          |
| `DTM*002`                             | the expected date, as the delivery we ask for, when the PO has one                                                            |
| `N9*L1*NOTES` + `MSG`                 | the PO's notes, at most four message lines of 264 characters; longer notes are the PDF's to carry                             |
| `N1*BY`                               | the store's name; `*91*` and our account number at the vendor when the vendor record has one (91: the id the seller assigned) |
| `N1*ST`, `N3`, `N4`                   | where it ships: the PO's ship-to store, or the customer's address on a drop ship                                              |
| `PO1`                                 | line number, quantity, `EA`, our cost each, `VP` the vendor's part number, and `BP` the catalog's own number when it differs  |
| `PID*F`                               | the line's description, 80 characters                                                                                         |
| `CTT`                                 | the number of lines                                                                                                           |

- Zero-quantity lines are cancelled lines and are left off (rule 31), as on the PDF.
- **Cost follows "View cost"**, as on the PDF (strip, never deny): a writer without `catalog.cost` gets `PO1` lines with no price. The kept file remembers whether it was written with costs (`EdiDocument.withCost`), and one that was is read back only by a holder of "View cost"; anyone else is told they can write a new one, which will carry none.
- The vendor's part number is the PO line's own `partNo` (the number that vendor knows the item by), falling back to the product's number. A line with neither is refused by name: a vendor's system cannot order an item with no number.

### The acknowledgment (855)

`readAcknowledgment` reads which of OUR orders it answers (`BAK03`), its kind (`BAK02`: `AD`, `AC`, `AK` accepted; `RD`, `RJ`, `RF`, `RO` rejected), the vendor's own order number (`BAK08`, else a header `REF*VN`), the day they acknowledged (`BAK09`), the order's dates (a header `DTM`: ship from `068`, `079`, `011`, `010` in that order; arrival from `067`, `069`, `017`, `002`; else the latest date of that kind on its lines), and for each `PO1` line the `ACK` segments under it: a status code in words (`LINE_STATUS`: accepted, backordered, quantity changed, price changed, rejected, and so on; a code with no words is shown as the code, never dropped), a quantity and a date.

- A number is read only if it is plain digits (never `NaN`, `Infinity` or an exponent), and a date only if it is a real calendar day.
- `acknowledgmentSays` puts it in a buyer's words: lines accepted exactly as sent are counted, every other line is listed ("Line 2 (FB-CHAIR): backordered 4, ships 2026-12-20").

### The receipt (997)

- **For their file** (`functionalAck`): `AK1` names their group, `AK2`/`AK5*A` each document in it, `AK9*A` the group. Holt writes one only for a file it read in full, so it always accepts: it does not write error detail (`AK3`/`AK4`).
- **For ours** (`readFunctionalAck`): which of our files it answers (`AK102`, the group number, which is the file's number since Holt writes them the same) and how it fared (`AK901`: `A` read with no errors, `E` with errors noted, `P` partly, `R` refused).
- A receipt is never answered with a receipt.

## Who is who: EDI identities

A file's header says who sends it to whom, each as a kind of id (the "qualifier") and an id.

- **The store's own**: `AppSettings.ediQualifier` and `ediId`, entered in Admin › Settings › "EDI with vendors" (`SettingsOverviewView.tsx` `EdiSection`; `parseEdiIdentitySetting` in `pages/api/admin/settings/index.ts`), resolved as `settings.ediIdentity`.
- **Each vendor's**: `Vendor.ediQualifier`, `ediId` and `ediLive`, entered on the vendor's form (`VendorDetailModal.tsx`; `readEdi` in `lib/vendorPatch.ts`, through `PATCH /api/vendors/[id]`, `catalog.pricing`).
- **Both or neither** (`parseEdiIdentity`, `ediShared.ts`): half an identity is refused when saved, and resolves to unset if it is ever stored. The kinds offered are `EDI_QUALIFIERS` (01 D-U-N-S, 08 UCC, 12 phone number, 14 D-U-N-S plus suffix, ZZ agreed between the two). An id is 1 to 15 characters, stored upper-cased, never containing a character that splits a file.
- **Test or live** is per vendor: `ediLive` is false until the store turns it on, and every file written for that vendor is then marked as a test file. A vendor's test cycle asks for exactly that, and a file can never be mistaken for a live order by default.

**Unconfigured fails closed** (rule 63): no file is written until the store and the PO's vendor each have an identity (`ediSetupProblem` says which is missing and where to enter it), and a vendor's file is not applied unless it is addressed to this store and sent by an identity exactly one vendor carries.

Nothing in the database stops two vendors being given the same identity. The reader refuses such a file by name ("An id names one vendor: take it off the one it isn't") instead of guessing.

## What is kept: `EdiDocument`

Migration `20261128120000_edi_documents` (additive). One row per document sent or read:

- `direction` (`OUTBOUND`, `INBOUND`), `transactionSet` (`850`, `855`, `997`), `vendorId`, `purchaseOrderId` (when it is about exactly one of ours), `controlNumber` (the file's number, `ISA13`), `setNumber` (the document's number in the file, `ST02`), `test`, `withCost`, `content` (the whole file, as sent or read), `created`, `createdBy`.
- `answers`, on a 997 only: the number of the file it is the receipt for.
- `receivedAt` / `receivedAs`, on a document we sent: set when the vendor's receipt for it is read. This is the only change ever made to a row.
- Unique on (`direction`, `vendorId`, `controlNumber`, `setNumber`). A file holding several documents is several rows carrying the same file.

**Numbering.** Our files count up per vendor: the next number is one more than the highest `OUTBOUND` number for that vendor (`nextControlNumber`). Two writers at once read the same number; the unique index refuses the second, and it is numbered again (up to five tries), as `lib/purchasing/poNumber.ts` does for PO numbers. **Every file written is a new file with a new number**, including the same PO written twice: a vendor's system refuses a number it has seen, so a PO changed and sent again must not reuse one.

## Writing a purchase order as a file

`POST /api/purchasing/orders/[id]/edi` (`purchasing.write`, the key that emails a PO; `WITH_COST`) → `writePurchaseOrder850`. It answers the kept file's id, and `GET /api/purchasing/edi/[documentId]` (`purchasing.read`, `WITH_COST`) serves it as a download (`text/plain; charset=us-ascii`, attachment).

Refused, with the reason: no store identity or no vendor identity (409, saying where to enter it); a cancelled PO; a vendor return; a PO with no live lines; a line with no part number; a PO that is not there (404).

**Writing a file does not send it and does not change the PO's status.** Emailing a PO marks a draft Submitted because the email went. A file on the buyer's computer has not reached the vendor, so the buyer marks the PO Submitted once it has.

## Reading a vendor's file

`POST /api/purchasing/edi/inbound` with `{ content, apply? }`, on `purchasing.receive` or `purchasing.write`: the keys that record an acknowledgment by hand on the PO screen, since this is the same act from the vendor's own file.

- **Without `apply`** it answers what the file says and what applying it would do (`previewInbound`), and writes nothing. The buyer reads a vendor's answer before it changes a purchase order.
- **With `apply: true`** (`applyInbound`) it does all of the following in one transaction, or none of it.

**The file as a whole** is refused (409, nothing kept) when: it is not readable X12; the store has no identity; it is addressed to another identity; no vendor carries the sender's identity, or two do; it is a test file and the vendor is Live; or a file with that number from that vendor was already read (the message gives the day). A live file from a vendor not yet set to Live is applied: it is a real answer.

**Each document** in it is kept as a row, and then:

- **An 855** confirms its purchase order when all of this holds: the PO exists and is that vendor's; the acknowledgment is not a rejection; the PO is a Draft, Submitted or Confirmed (`ACKNOWLEDGEABLE_PO_STATUSES`); and there is a vendor order number, the file's or the one already on the PO (`confirmProblem`, the same question the PO screen's route asks, rule 42). Confirming sets `status` `CONFIRMED`, `vendorAckNumber`, `vendorAckDate` (theirs, else today), and `estimatedShipDate` / `expectedDelivery` only where the file gives them. It is one conditional update (`confirmFromAcknowledgment`): a PO received or cancelled between the reading and the write is not confirmed over, and the whole file is refused ("changed while this file was being read").
  - **A Draft is confirmed too.** By hand a PO goes Draft → Submitted → Confirmed. The vendor's own acknowledgment is the proof that the order reached them, so it does not wait for someone to press Submitted.
  - **A rejection is kept and changes nothing.** It shows in the PO's EDI history; what to do about it is the buyer's.
  - Anything else (a PO that is received, closed or cancelled; another vendor's PO; a number Holt does not have; no vendor order number) is kept with the reason shown, and changes no purchase order.
  - **Lines are not changed.** A backorder, a changed quantity or price, a substitute: each is shown to the buyer and kept, and stays visible on the PO's page (`keptAcknowledgmentSays` reads it again from the kept file). Changing a PO's lines from a vendor's file is not done.
- **A 997** marks the files of ours it answers (`receivedAt`, `receivedAs`). One that answers a number Holt never sent to that vendor says so and marks nothing.
- **Any other document** (an 810, an 856) is kept with "Holt doesn't read this kind of document yet."

**Then the receipt.** For every group in their file that held something other than receipts, Holt writes a 997 (`writeReceipt`), numbered in the store's own count to that vendor and marked test or live as their file was. It is kept as an `OUTBOUND` row whose `answers` is their file's number, and the response carries its id so the screen can offer it at once. It is about one PO when their file was; a file about several POs gives a receipt that belongs to none alone, which each of those POs' pages still lists (found by `answers`).

## On the purchase order's page

`EdiPanel.tsx`, under the PO's Print and Email buttons, fed by `GET /api/purchasing/orders/[id]/edi` (`purchasing.read`) → `purchaseOrderEdi`.

- **Shown only when the store and the PO's vendor both have an identity, or something was already exchanged about this PO.** A store that does not trade by EDI, and a vendor it does not trade with that way, show nothing.
- **Write as an EDI file (850)**: for a holder of `purchasing.write`, on a PO that is not cancelled and not a return. The browser saves the file; the page stays.
- **Read a file from the vendor**: for a holder of `purchasing.write` or `purchasing.receive` (`canAcknowledge`, from `orders/[id]/page.tsx`). The file is read in the browser as text and previewed; **Apply it** is offered only when the file has no problem of its own and at least one document would do something. After applying, the page offers the receipt to save and send back.
- **The history**: every document, which way it went, its file number, when and by whom, and where it stands ("No receipt from their system yet", "Their system: read with no errors, Nov 28, 2026", "To send back to the vendor"), with what a vendor's acknowledgment said under it, and Save.

## Elsewhere

- **Vendor merge** (`lib/vendors/mergeVendor.ts`): a vendor with EDI files is not merged away (`VENDOR_REFERENCES.EdiDocument`). Its files are numbered in its own count and addressed to its own identity; moved, two counts would collide and the history would read as another vendor's. Merge the other vendor into it. An identity with no files behind it is carried to the kept vendor when that one has none (`TAKEN`).
- **Data export** (`lib/genericExport.ts`): a vendor's `ediQualifier`, `ediId` and `ediLive` are exported with its other details.
- **Demo seed**: `EdiDocument` is `skipped` in `prisma/seed/coverage.ts` (the demo's vendors are invented and trade no files), and the seed sets no identities.
- **Test reset**: `EdiDocument` is in `TABLES_FOR_TEST_RESET`.

## Tested

- `__tests__/ediX12.test.ts`: the writer against a file written out by hand; a file read back; a vendor's file read with other separators, line breaks and a byte-order mark; each trailer disagreement and each kind of cut refused in words; text and numbers as fields; an identity as entered.
- `__tests__/ediPurchasingDocuments.test.ts`: the 850's segments by hand (with and without cost, a drop ship, long notes); the 855 read in full, in a buyer's words, with a rejection, with hostile numbers and dates; the 997 written and read.
- `__tests__/fuzz/ediX12.fuzz.test.ts`: the readers never throw and answer a file or reasons; every number is finite and every date a real day; **any one trailer field changed refuses the file**; a 5,000-segment file and a 150,000-character field are answered in under a second.
- **Each of those was proven able to fail** (rule 65): five changes to the writer and the readers each failed the unit tests, and seven failed the fuzz test (a reader that took any text as a number, and each of the six trailer checks removed in turn). The first version of the fuzz test passed two of those seven; its generators were sharpened until it did not.
- `__tests__/vendorPatchEdi.test.ts` and `__tests__/appSettings.test.ts`: an identity saved on a vendor, and resolved from settings.
- `__tests__/integration/ediDocuments.integration.test.ts` (**written, not yet run**: the shared test database did not have the new columns when this was written, and bringing a schema change to it is the integration setup's own `prisma db push`, which an agent session may not run; [NEEDS VERIFICATION] until it has passed): the routes through their gates on the real database: the 850 written and numbered, with and without cost, each refusal; a vendor's file previewed and applied, a draft confirmed, the same file refused twice, their receipt marking ours, a file for another store or from an unknown sender refused, test against Live, a rejection kept, POs past acknowledging left alone, two POs in one file; the settings and vendor routes; the vendor merge.
- In a headless browser against the dev build and a seeded scratch database (2026-11-28), through the screens: the store's id saved in Settings and a vendor's on the vendor; a submitted two-line PO written as an 850 (the saved file read back and checked by eye against the layouts); a vendor's 855 previewed and applied (the PO became Confirmed with their order number and dates, checked in the database); the receipt saved; the vendor's 997 for our file marking it read; the same file refused a second time and a file addressed to another store refused, each with Apply not offered. No API errors.

## Not built

- **Transport.** No SFTP, no AS2, no VAN connection, and no schedule: the files are saved and chosen by hand. The plan is SFTP first and AS2 where a vendor requires it, with the connection as the store's own setting per vendor, and every automation switchable and timed from Settings as the others are.
- **A vendor's own flavour.** One layout is written for every vendor. A guide that asks for other codes or segments needs a profile for that vendor (configuration naming a runner from the registry, rules 61 and 62), which does not exist yet.
- **Other documents**: PO changes and cancellations (860), ship notices (856), invoices (810), price catalogs (832), vendor stock (846).
- **Units.** Every line is written as `EA`. A PO line has no unit of measure, so a quantity that is a length (fabric by the yard) is written as "each".
- **Ship-to on a special-order PO.** A PO raised for a customer's order has no ship-to store, so its 850 carries no `N1*ST`, as its PDF prints none.
- **Error detail in receipts.** Holt's 997 always accepts a file it could read, and reads only the group's result from a vendor's.
- **More than one interchange in a file.**

## Key files

| File                                                              | What it holds                                             |
| ----------------------------------------------------------------- | --------------------------------------------------------- |
| `app/src/lib/edi/x12.ts`                                          | the format: `readX12`, `writeX12`, `x12Text`, `x12Number` |
| `app/src/lib/edi/purchaseOrder850.ts`                             | a PO as an 850's segments                                 |
| `app/src/lib/edi/acknowledgment855.ts`                            | an 855 read, and said in words                            |
| `app/src/lib/edi/functionalAck997.ts`                             | a 997 written and read                                    |
| `app/src/lib/edi/ediDocuments.ts`                                 | writing, previewing, applying, and the PO page's history  |
| `app/src/lib/edi/ediShared.ts`                                    | identities, limits, and the shapes the screens share      |
| `app/src/pages/api/purchasing/orders/[id]/edi.ts`                 | a PO's EDI history, and writing its 850                   |
| `app/src/pages/api/purchasing/edi/[documentId].ts`                | a kept file as a download                                 |
| `app/src/pages/api/purchasing/edi/inbound.ts`                     | a vendor's file, previewed or applied                     |
| `app/src/app/(dashboard)/app/purchasing/orders/[id]/EdiPanel.tsx` | the PO page's EDI section                                 |
| `app/src/components/edi/EdiIdentityFields.tsx`                    | the two identity fields, for Settings and the vendor form |
