# Service Dispatch

Scheduling and tracking of service appointments: measure, install, delivery, house calls, and return pickups on a delivery run. Installer roster and delivery zone management.

## Appointment Status Transitions

```
PENDING -> SCHEDULED -> CONFIRMED -> IN_PROGRESS -> COMPLETED
   \           \            \            \
    +-----------+------------+------------+--> CANCELLED
```

All transitions enforced by `isValidTransition()` in `serviceDispatchService.ts`. Never set status directly.

## Auto-Sync

`syncServiceAppointments()` creates PENDING appointments for service line items when an order is confirmed (QUOTE -> ORDER via first payment). Cancels appointments when line items are cancelled. Called from `postPayment()` in `paymentService.ts`.

## Delivery Zones

ZIP-based delivery zone pricing. `DeliveryZone` has `DeliveryZoneZip` children mapping ZIP codes to the zone. Zone pricing stored on the zone record.

**Zones are deployment data**: zones and their ZIP lists are entered per deployment. (An early zone-seeding migration is not part of this repository's migration history.)

**The settings page and what it reads** (`admin/service/delivery-zones/DeliveryZonesView.tsx`): `GET /api/service/delivery-zones` answers a bare list, each zone counting its ZIPs in `_count.zipCodes`, and `perPieceFee` can be null. With `?zipCode=` it answers that ZIP's zone, or null. `[id]/zips` answers a bare list of rows on GET, and takes `zipCodes` on POST and DELETE. POST answers `{ added, reassigned, invalid }`: two counts and a list. Until 2026-11-06 the page read `.zones`, `.zips` and `.zone` and sent `zips`, so it listed no zones whatever was saved. Held to the real routes by `__tests__/integration/deliveryZoneZips.integration.test.ts`.

**ZIP+4 handling**: the POS customer addresses include ZIP+4 format (e.g., `12345-6789`). All dispatch APIs strip ZIP to 5 digits before zone lookup. Any new zone-matching code must do the same (`zip.substring(0, 5)`).

**One lookup for one ZIP (2026-10-29).** `zoneForZip()` in `lib/delivery/deliveryFee.ts` is the zone that delivers to an address. It matches by the first five digits, skips a switched-off zone (`isActive: false`), and picks the first zone by `sortOrder` when a ZIP is listed in two. `orderDeliveryZip()` beside it is the address chain below (the order's delivery address, else the customer's first address by id). Both the delivery fee and run assignment (`lib/deliveryService.ts`, which stamps `ServiceAppointment.deliveryZoneId`) use them. The dispatch boards still build their own ZIP-to-zone maps in bulk (`ready-to-deliver.ts`, `orders-by-zone.ts`, `delivery-planner.ts`). Those maps don't skip switched-off zones, and a ZIP in two zones goes to whichever row came last. That is in ROADMAP, not fixed. The old `resolveDeliveryZone()` had no callers and is gone.

**The zone's fee goes on the order (GAP-09, 2026-10-29).** The zone's fee for a sale is `baseFee + perPieceFee × pieces` (`zoneFee()` in `lib/delivery/deliveryFeeShared.ts`). A piece is a unit of goods going out on the truck (`deliveryPieces()`). Returns, take-with lines, lines with no product and cancelled or zero lines don't count, and a cut length is one piece. The register shows the fee and the order charges it as a line of its own. See sales-orders.md, "Delivery fee".

**A fee on an order is owed like any line (2026-11-30).** `setDeliveryFee` ends by bringing the customer's account into line with the order (`syncOrderLedger`, `lib/sales/orderLedger.ts`): a fee charged, changed or taken off an order posts the difference as a `SALE` entry, tax included. On a quote it posts nothing, since a quote's lines are not owed. `sales-orders.md`, "An order on its customer's account".

**Customer address fallback**: the POS does not export delivery addresses (`SalesOrder.deliveryAddressId` is NULL for all imported orders). All dispatch APIs use the fallback chain: `deliveryAddress ?? customer.addresses[0]`. Any new dispatch code must follow this pattern.

## Conveyance / Delivery Method

the POS does not export `deliveryMethod` or `dispatchStatus`. Both fields exist on SalesOrder but are NULL / defaulted for all imported orders. Until the POS conveyance data is available, **all orders are treated as deliveries**. When conveyance comes over, re-add `deliveryMethod` filtering to the dispatch APIs:

- `api/dispatch/ready-to-deliver.ts`
- `api/dispatch/delivery-planner.ts`
- `api/dispatch/orders-by-zone.ts`

The `DispatchStatus` enum (PO_PLACED, RECEIVED_IN_WAREHOUSE, READY_FOR_PICKUP, SCHEDULED_DELIVERY, FULFILLED, CANCELLED) is also unused -- the dispatch pages use PO-based in-stock detection instead. Re-evaluate `DispatchStatus` when conveyance is available.

## Dispatch Dashboards

**Access (2026-11 role-list sweep).** Every page under `/app/dispatch` (the
board, Ready to Deliver, the planner, a run, a pick list, the driver screen) and
the Warehouse dispatch queue (`/app/warehouse/dispatch`) open on Operate
warehouse (`warehouse.operate`). So does every route under `/api/dispatch`:
`assign-order`, `delivery-planner`, `orders-by-zone`, `pencil-in`,
`ready-to-deliver` and `pick-lists/[id]/items` moved off a
MANAGER/ADMIN/WAREHOUSE role list, and runs, stops, vehicles, pick lists and
unassigned were already on it. A page opens exactly when its data loads. By
default the Owner, Administrator, General Manager, Manager, Warehouse, Dispatch
and Installer hold the key. General Manager, Dispatch and Installer gained the
board, planner and Ready to Deliver. A custom or edited role follows its Roles
grant, not the staff enum. View warehouse (`warehouse.read`) opens only the
Warehouse menu item and hub; no dispatch read is on it. Tested by
`dispatchRouteGates.integration.test.ts`.

**Left open:** the dispatch queue's status buttons call
`PUT /api/sales/orders/[id]/dispatch` (Write orders, `sales.write`), so
Warehouse, Dispatch and Installer can open the queue but its status change
answers 403. The run page's driver picker reads `GET /api/staff` (Manage staff,
`staff.manage`) and swallows the refusal, so it lists no drivers for Manager,
Warehouse, Dispatch or Installer.

Three dispatch planning pages under `/dispatch/`:

### Ready to Deliver (`/dispatch/ready-to-deliver`)

Shows ORDER-status orders where all items are physically in the warehouse. "Ready" is determined by PO-based in-stock logic: an order is ready when it has no POs, or every PO is `RECEIVED_FULL` / `SHORT_CLOSED`. Orders on a run are excluded, by the board's rule ("On a run" below), so the rest of a part delivery is listed again.

Grouped by delivery zone, longest waiting first. **Days Waiting** (color-coded: green <3d, amber 3-7d, red >7d) counts from when the order became ready to go: the latest receipt (`ReceivingRecord.receivedDate`) across its POs, or its order date when it has no PO (`lib/delivery/readySince.ts`). A PO counted as received with no receipt on record, as an imported one can be, has no such day: the column shows "—" and the order sorts last. Before 2026-12-12 it counted from the order date. "Scheduled" reads the order's waiting delivery appointment (`UNASSIGNED_DELIVERY_WHERE`), so a completed stop's past date no longer reads as scheduled. Summary cards: total orders, scheduled, needs scheduling, zone count.

**API**: `GET /api/dispatch/ready-to-deliver`

### Delivery Planner (`/dispatch/planner`)

Forward-looking planning tool for inbound POs (SUBMITTED, CONFIRMED, RECEIVED_PARTIAL) linked to sales orders. Grouped by delivery zone with week sub-grouping (e.g., "Week of Apr 13").

**Features**:

- Zones start collapsed. Clickable metric cards filter by "Due This Week", "Due Next Week", "2-4 Weeks", "No ESD", or all ("Total Inbound"). Weeks start on Monday. "2-4 Weeks" is an ESD after next week, through the end of the fourth week from this one. An ESD already past, or further out, is counted only in Total Inbound.
- Customer context badges: green "N in stock" (other orders ready now), blue "N more inbound" (other orders also pending). Helps decide partial vs. full delivery.
- Pencil-in: inline date picker per PO row. Creates/reuses a PLANNING delivery run for the chosen date and assigns the order. Green "Planned: date" badge appears; tap to remove. Penciled-in orders appear on the dispatch board for that date.

**APIs**: `GET /api/dispatch/delivery-planner`, `POST/DELETE /api/dispatch/pencil-in`

### Pencil-In Flow

The pencil-in creates real records (ServiceAppointment SCHEDULED + DeliveryStop PENDING on a PLANNING run) so the dispatch board shows them. Shared `assignOrderToRun()` and `findOrCreatePlanningRun()` in `lib/deliveryService.ts` are used by both the pencil-in endpoint and the dispatch board's `assign-order.ts`.

### Dispatch Board (`/dispatch`)

Drag-and-drop board for assigning customer orders to delivery runs (trucks). Left panel shows unassigned customers grouped by zone (collapsed by default). Right panel shows trucks with sortable stop lists.

Uses `@dnd-kit/core` with reusable components in `components/dnd/`. Dropping a customer puts a `DeliveryStop` on the run for each of their orders (`assignOrderToRun`). An order with a delivery appointment waiting in the pool (the rest of a part delivery, or a failed or undone delivery) gets the stop on that appointment, which becomes SCHEDULED if it was PENDING. Any other order gets a new `ServiceAppointment` (DELIVERY, SCHEDULED). So an order put on a run from the board also leaves the run page's Add Stop list. Before 2026-12-12 the board always made a new appointment and left the waiting one in Add Stop's list.

**On a run** (`ON_A_RUN_DELIVERY_WHERE`, `lib/deliveryService.ts`) is a DELIVERY appointment whose stop is not COMPLETED. An order counts as on a run when it has one. That keeps it off the board's Unassigned and off Ready to Deliver. `assignOrderToRun` refuses it ("Order is already assigned to a run"), and the planner reads its "Planned" date from it. A completed stop does not count, so after a part delivery the order's rest is back on Unassigned. Until 2026-12-12 any stop counted, completed or not, so the rest never came back to the board and could go out only through Add Stop.

In-stock filter (default: on) requires ALL of a customer's orders to have all POs received. A customer with any order still pending will not appear when the filter is on.

The trucks' item counts (`GET /api/dispatch/runs?include=stops`, `_count.lineItems`) count goods lines only (`COUNTED_ITEM_LINE`, quantity not 0): cancelled, replaced, zero-quantity and gift card lines are left out (rules 31, 33).

**API**: `GET /api/dispatch/orders-by-zone` (unassigned orders by zone), plus run/stop/vehicle CRUD endpoints under `api/dispatch/`.

### A run's page (`/dispatch/run/[id]`)

- **Pick list**: each pick list generated for the run is a link to its page (`/app/dispatch/pick-list/[id]`). `GET /api/dispatch/runs/[id]` answers `pickLists` (id and number, oldest first). Before 2026-12-12 the route did not send them, so the page showed no pick list at all.
- **Add Stop** lists the dispatch pool (`GET /api/dispatch/unassigned`, `UNASSIGNED_DELIVERY_WHERE`): delivery appointments in an open status with no stop. It lists appointments, not orders, so an order never put on a run is not in it; that order is on the board. The rest of a part delivery is in both.

### The driver's screen (`/dispatch/driver`)

Opens today's in-progress run whose driver is the signed-in staff member (`GET /api/dispatch/runs?driver=me`, found by `sessionStaffMember`). If they drive more than one, it lists those to choose from. If they drive none, it says so and lists every run in progress today to choose from, with each run's truck and driver. With no run in progress it says so. The rule is `driverRunChoice` (`lib/fulfilment/driverRun.ts`); the choice holds until the page is reloaded or the run is completed. Before 2026-12-12 it opened the first in-progress run of the day, whoever drove it. The screen fits a 375px phone: the page and the signature pad had minimum widths that made it scroll sideways.

**Reaching these screens.** The Warehouse hub (`app/(dashboard)/app/warehouse/page.tsx`) has a "Driver's Screen" card and a "Pickup Schedule" card (`/app/warehouse/pickups`). A card shows to whoever its page opens for (`lib/auth/hubCards.ts`): Operate warehouse for the driver's screen, Take returns (`sales.return`) for the pickup schedule.

**The store's order flags (GAP-07, 2026-11-03)** show as chips beside each unassigned order on the board, under the customer on a run's page and on the driver's stop card: "Call before delivery", "Fragile" (sales-orders.md "Invoice tools"). `orders-by-zone` answers them sorted; `GET /api/dispatch/runs` and `GET /api/dispatch/runs/[id]` select them as stored, and the screens sort them with `flagRefsOf` (`lib/sales/orderFlagsShared.ts`).

## Run stop outcomes

Since PR 4 of the ledger plan (`docs/domains/inventory.md` → "The handheld
floor", DECISIONS #23). `PUT /api/dispatch/stops/[id]` decides nothing itself:
`lib/fulfilment/stops.ts` does.

- **Arrived.** A stop goes PENDING → ARRIVED directly: nothing sets EN_ROUTE,
  so with only PENDING → EN_ROUTE allowed, "Mark Arrived" was refused and no
  stop could be completed (fixed 2026-10-16; `deliveryService.ts`).
- **Completed.** `completeStop` claims the stop first (it sets COMPLETED only
  where the stop was not already COMPLETED), so a driver's retry or two racing
  taps hand nothing over twice. Then:
  - **A delivery** carries `delivered: [{ orderLineItemId, quantity }]` from
    the driver screen. All of it is the handover (`markHandedOver`).
  - **Less than all of it** is a part delivery (`recordDelivery`): the units
    that went leave stock and `fulfilledQty` goes up, and the order stays open.
    Nothing at all is refused: that stop could not be done.
    A new PENDING DELIVERY appointment for the rest goes into the unassigned
    pool (`/api/dispatch/unassigned`), copying the customer, address, zone and
    access notes. The order is back on the board's Unassigned and on Ready to
    Deliver ("On a run" above). The order's change log gets PARTLY_DELIVERED.
  - **A return pickup** (`RETURN_PICKUP`) sets the return to PICKUP_COMPLETED
    and the appointment to COMPLETED. It is never a handover.
- **Could not be done** (`{ failReason }`, "Couldn't deliver" / "Couldn't
  collect" on the driver screen). `failStop` removes the stop from the run,
  adds the reason to the appointment's notes, and writes DELIVERY_FAILED or
  RETURN_PICKUP_FAILED on the order. A delivery's appointment is back in the
  unassigned pool (`UNASSIGNED_DELIVERY_WHERE`: any open status, IN_PROGRESS
  included, with no stop). A return keeps its appointment and its PICKUP_SCHEDULED
  status, with the reason added to its pickup notes, and goes on a run again
  from the pickup schedule. Nothing was handed over, so nothing is reversed:
  the stock stays committed to the order. A delivery's units stay on the
  run's truck (`lib/fulfilment/truck.ts`, DECISIONS #25) until it is unloaded.
- The driver screen's message comes from what the server did (`completion` in
  the response), never from the counts it sent.
- **Completed by mistake** (GAP-07, since 2026-11-03). A manager undoes the
  handover from the order page (`lib/fulfilment/undoHandover.ts`;
  sales-orders.md "Undoing a handover"). Its stop comes off the run, deleted
  with whatever proof was captured on it, and its appointment is PENDING again
  in the unassigned pool, with the reason in its notes. The units come back
  committed to the order at the store's loading bay, since a finished run's
  truck has left service. Only the handover can be undone, not a part delivery
  before it.

**Completing a run.** `PUT /api/dispatch/runs/[id]/status` moves a run
PLANNING → LOADED → IN_PROGRESS → COMPLETED, through
`lib/fulfilment/runs.ts` `setRunStatus`. COMPLETED is refused while any stop on
the run is not COMPLETED, and the message names how many are open. A stop that
could not be done comes off the run, so nothing legitimate is left open.

The run's truck is a place, one per store it loads at (DECISIONS #25). LOADED,
from the desk here or from Pick and load on a handheld, moves what is at the
loading bay onto it. COMPLETED is also refused while anything is still aboard;
the message lists what, and the fix is to unload it to a loading bay on Pick
and load. A completed run's truck places are retired. The
driver screen hides "Complete Run" until every stop is done. Before 2026-10-16
that was the only check, so the desk or any other caller could close a run with
deliveries unaccounted for. The route, like the stop route, takes
`warehouse.operate`, as the run and stop-list routes beside it do. Installers
deliver and hold it; the old role list (MANAGER, ADMIN, WAREHOUSE) refused them
on the driver screen they could open.

The route's transitions are stricter than `deliveryService.ts`
`VALID_RUN_TRANSITIONS`, which also allows PLANNING → COMPLETED. Whether a run
can be closed without being loaded is an open owner decision, so the route
keeps refusing it until that is made, and the two tables merge then.

**Return pickups on a run.** On the pickup schedule (`/app/warehouse/pickups`),
"Add to run" posts `{ returnId }` to `/api/dispatch/runs/[id]/stops`
(`warehouse.operate`). `scheduleReturnPickup` creates the RETURN_PICKUP
appointment (linked by `ServiceAppointment.returnId`, one per return) and its
stop as the run's last, and moves the return to PICKUP_SCHEDULED. It refuses:

- a return that needs no pickup;
- a return already on a run;
- a completed run.

A pickup stop's order is kept off the run's pull list and pick list
(`pullList.ts`, `pick.ts`): the stop brings goods back, it takes none out.

## Service checklists (GAP-11, 2026-11-01)

The owner chose task checklists for "service work-order templates". A checklist
is the steps a kind of service job takes. "Recliner mechanism repair", for
example, is photograph the mechanism, order the part, book the technician,
confirm with the customer.

- **Where they're set up.** Setup › Service settings › Checklists
  (`ServiceChecklistsSection.tsx`), gated like the rest of that page
  (`admin.config`). The store makes its own, and none ship. A step has a title,
  an optional note, and how many days after the checklist is applied its task
  is due (0 to 365, or blank for no due date). A checklist holds 1 to 30 steps.
  Saving the steps replaces the whole list, in the order sent
  (`updateChecklist`).
- **Applying one.** The case page's "Add a checklist" picker (`ApplyChecklist.tsx`)
  calls `POST /api/service/cases/[id]/checklist` (`service.write`, like the
  case's notes and tasks). `applyChecklist` (`lib/service/checklists.ts`) makes
  one `ServiceTask` per step, in step order, unassigned and pending. Each is due
  its days after today on the store's calendar (`AppSettings.timezone`,
  `businessDayKey`), stored as midnight UTC of that day, as the hand-added task
  form stores its dates.
- **A copy, not a link.** Editing or deleting a checklist changes no case
  already given it. `ServiceTask.checklistId` remembers where a task came from,
  only so the same checklist isn't given to a case twice (409). It is cleared
  when the checklist is deleted (ON DELETE SET NULL). An advisory lock per case
  (space `5_461_073`) makes two clicks on Apply give it once.
- **Switched off** checklists stay listed in Settings but aren't offered on a
  case. A case can't be given one (409).
- **Task order.** A checklist's tasks are made in one statement and share a
  `created` time, so both task readers (`cases/[id]/index.ts`, `cases/[id]/tasks.ts`)
  order by `created`, then `id`.
- **Due dates on the case page** show the stored day. They used to be formatted
  from the timestamp, which showed the evening before west of UTC (fixed with
  this work).
- **Lists the service screens read** (also fixed with this work). The case
  type, status and priority routes (`api/service/settings/*`) answered a bare
  list while every screen read `{ types }`, `{ statuses }`, `{ priorities }`, so
  Service Settings showed none and the new-case form offered no type or
  priority. They answer the wrapped shape now (`serviceSettingsRoutes.integration.test.ts`).
  `/api/staff` answers a bare list too. Four screens read `.staff` from it and
  so listed nobody: the new-case form's and case page's assignee, the service
  list's "My cases" lookup, and a delivery run's driver picker. They read the
  list now. The run's picker asked for `?role=WAREHOUSE`, which the route never
  honoured, and now asks for every active staff member.

Left open (ROADMAP GAP-11):

- The service dashboard counts a task as overdue once its due date is before
  now (`dashboard.ts`). A task due today counts from midnight UTC, not from the
  end of the store's day.
- No checklist is applied automatically by case type, and the new-case form
  doesn't offer one.
- Emails from a case: `ServiceEmail` is still unread and unwritten.
- New case's type and priority lists and the case page's status list are still
  empty for anyone without Manage staff (`staff.manage`: the Owner,
  Administrators, General Managers, People Operations). The lists have answered
  to View service since 2026-11-21 ("Who may use the service routes" below). But
  both screens fetch them in one `Promise.all` with `GET /api/staff`, which takes
  `staff.manage`, and its 403 empties the whole batch (`NewServiceCaseView.tsx`,
  `CaseDetailView.tsx`). The Service queue's filters don't read `/api/staff`, so
  they now fill. A staff-picker read on the service keys would close this.
- New case sends no `statusId`, and `POST /api/service/cases` requires one, so
  New case answers 400 whoever submits it.
- `GET /api/service/installers` answers a bare list, but Admin > Service >
  Installers and the dispatch board's installer picker read `.installers`, so
  both show no installers.
- The Service dispatch board asks `GET /api/service/dispatch` for `status=...`,
  but the route filters on `tab` (default pending), so all three of the board's
  tabs show pending appointments.

## Who may use the service routes (2026-11-21)

Every route under `pages/api/service/` is on a permission key except
`house-calls/index.ts` and `house-calls/[id].ts`. Most were role lists, and four
routes also checked the staff enum inline: opening a case, adding a case task,
rescheduling an appointment, and any non-GET on the appointment list. Those
inline checks did three things wrong. They refused the Owner, because
SUPER_ADMIN matches ADMIN only inside `decideRoleAccess`. They ignored View as.
And they let every custom role through as enum DESIGNER.

- **Cases.** In `cases/index.ts`, GET (the Service queue) takes View service
  (`service.read`) and POST (New case) takes Work service (`service.write`).
  A note's author (the new case's first note, and `cases/[id]/notes.ts`) and
  the dashboard's "My cases" count are the caller's own active staff row, found
  by the session's User id (`sessionStaffMember`; staff-auth.md "Who the caller
  is"). Until 2026-11-21 they were found by the session's email, and a session
  without one matched whichever staff row came first.
  `cases/[id]/tasks.ts` takes Work service, like the case's other routes.
  Register and Marketing hold neither key. They lose the API-only reads of the
  queue and of a case's tasks that their role lists gave them; no screen of
  theirs calls either route. General Manager, Dispatch and Customer Service gain
  both routes. Before, they could open the Service queue, but its list refused
  them.
- **Appointments.** `dispatch/index.ts` and `dispatch/[id].ts` take Work
  service. Rescheduling and assigning the installer (`dispatch/[id].ts` PUT)
  also need Operate warehouse (`warehouse.operate`), answered through
  `{ also }`. That is the key `dispatch/[id]/status.ts` requires. The change
  adds the Owner, General Manager and Dispatch. A non-GET on the list answers
  403 without the key and 405 with it.
- **Setup.** These routes take Set up service (`service.setup`) or the key their
  screen opens on: delivery zones (`delivery-zones/*`), installers
  (`installers/[id].ts` and POST on `installers/index.ts`), case types, statuses
  and priorities (POST on `settings/types.ts`, `statuses.ts` and `priorities.ts`,
  and every method on their `[id]` routes), and email templates
  (`email-templates/*`). The screen keys are Change settings (`admin.settings`)
  for zones and installers, and Manage configuration (`admin.config`) for case
  settings and templates. Set up service is marked sensitive, because a zone's
  fee is charged on orders. It starts on the Owner, Administrators and Managers,
  the audience of the old MANAGER/ADMIN lists. The screens keep their keys, so
  Managers still make these writes by API only, as before. Moving the screens
  onto the key, or unticking it for Managers, is the owner's call.
- **Lookup reads.** GET on `settings/types.ts`, `statuses.ts` and
  `priorities.ts` takes View service, Work service, Set up service or Manage
  configuration: the keys of the screens that read them. So every View service
  holder now reads them, where before only Managers and Administrators could.
  GET on `installers/index.ts` also takes Operate warehouse, for the dispatch
  board's installer picker. That list carries each installer's phone and email,
  and the change adds General Manager, Dispatch, Warehouse and Installer.
- **A store's own role** follows its grants. Its staff carry the enum DESIGNER,
  which every case list let through.
- **Unchanged, pending the owner.** The Service dispatch board
  (`/app/service/dispatch`), both house-call pages and the two house-call routes
  keep their role lists. `pagePermissions.ts` records the pages' proposed keys
  as `widensFrom`. Until the board converts, General Manager and Dispatch can
  reschedule by API only, and General Manager, Dispatch and Installer can read
  the installer list by API only.

Held by `serviceRouteKeys.integration.test.ts`.

## Key Files

- `lib/fulfilment/stops.ts` -- what a stop's outcome does: `completeStop`, `failStop`
- `lib/fulfilment/runs.ts` -- `setRunStatus`: a run's transitions, and no COMPLETED while a stop is open or anything is on the truck
- `lib/fulfilment/truck.ts` -- the run's truck as a place: `boardRun` (loading), `unloadRun`, `aboard`, `retireTruckPlaces`
- `lib/fulfilment/handover.ts` -- `markHandedOver` (the handover) and `recordDelivery` (a part delivery). Since 2026-11-30 the handover also puts the order on its customer's account if it was not there yet (`syncOrderLedger`): a quote handed over straight from the counter becomes `FULFILLED` without ever going through `promoteQuoteToOrder`, and was owed by nobody's ledger (`sales-orders.md`, "An order on its customer's account"). An order already on the account posts nothing more.
- `lib/fulfilment/returnPickup.ts` -- `scheduleReturnPickup`, `completeReturnPickup`
- `lib/fulfilment/deliveredLines.ts` -- the driver screen's delivered counts (pure)
- `lib/fulfilment/driverRun.ts` -- `driverRunChoice`: which run the driver's screen opens, or which to choose from (pure)
- `lib/delivery/readySince.ts` -- Ready to Deliver's Days Waiting: `readySince`, `daysWaiting` (pure)

- `lib/serviceDispatchService.ts` -- transitions, number generation, auto-sync
- `lib/deliveryService.ts` -- `UNASSIGNED_DELIVERY_WHERE` (the pool) and `ON_A_RUN_DELIVERY_WHERE` (on a run), delivery zone resolution, assignOrderToRun(), findOrCreatePlanningRun(), `generatePickList()` (a run's or an order's pick list, written from the pull list in `lib/fulfilment/pullList.ts`: active lines only, the order's own committed stock at the place it sits, what is already staged or at the pickup place left off, units at another store flagged), `pickListForClient()` (every pick-list response goes through it: a line's quantity is Decimal, a part roll, and is sent as a number)
- `lib/paymentBalance.ts` -- `computeBalance()` used by dispatch board for balance due
- `pages/api/dispatch/` -- dispatch API endpoints (orders-by-zone, ready-to-deliver, delivery-planner, pencil-in, runs, stops, vehicles, assign-order)
- `app/(dashboard)/app/dispatch/` -- dispatch pages (board, ready-to-deliver, planner, run, pick list, driver), all on `warehouse.operate`
- `pages/api/service/` -- service appointment API endpoints
- `pages/api/service/house-calls/index.ts` -- books a house call and the order line that charges for it; the line's cost is the house-call product's cost through `productCost` (landed, else catalog: `docs/domains/sales-orders.md`, "A new line's cost"). The order it opens names the designer as its seller both ways, staff member and name, through `sellerColumns` (since 2026-11-27; it wrote the name and no link before: `docs/domains/sales-orders.md`, "An order written here names its seller both ways")
- `pages/api/service/purchase-order-lookup.ts` -- the "Link PO" search on a case task: PO number and vendor name only (no totals, cost or notes), gated on `service.write` like the task save it serves. The purchasing list (`purchasing.read`) stays with purchasing
- `app/service/house-calls/new/NewHouseCallView.tsx` -- the form offers the saved addresses the customer search already returned (`useCustomerSearch`, `addresses`). `GET /api/customers/[id]/addresses` does not exist; that route writes only
- `pages/service/` -- service pages (dispatch queue, house calls)
- `lib/service/checklists.ts` -- service checklists: Settings writes and `applyChecklist` (GAP-11); `lib/service/checklistsShared.ts` -- their limits and shapes, shared with the screens
- `pages/api/service/checklists/` -- the store's checklists (GET active: `service.write` or `admin.config`; GET ?all, POST, PUT, DELETE: `admin.config`); `pages/api/service/cases/[id]/checklist.ts` -- give a case one
- `components/dnd/` -- reusable drag-and-drop components (DndBoard, DroppableColumn, SortableList, SortableItem)

## Verification Checklist

- [ ] `npm test -- serviceDispatch` passes
- [ ] Status transitions use `isValidTransition()` -- never set directly
- [ ] New appointment types added to `ServiceAppointmentType` enum in schema
- [ ] Auto-sync tested when modifying payment flow
- [ ] Dispatch APIs use customer address fallback (not just deliveryAddress)
- [ ] Dispatch APIs strip ZIP to 5 digits before zone lookup

## Test Coverage

Covered: `serviceDispatch.test.ts` (transitions, number generation)

Covered: `serviceRouteKeys.integration.test.ts`. It checks who each converted route admits: the Owner on cases, tasks and rescheduling; Register and Marketing refused the case queue and tasks; the lookup lists on View service; rescheduling on Operate warehouse; setup refused to General Manager, Warehouse, Dispatch, Customer Service and Designer; the bookable-services catalog on Change settings; and a store's own role by its grants. `dispatchRouteGates.integration.test.ts` does the same for the six `/api/dispatch` routes on Operate warehouse.

Covered: `fractionalStock.integration.test.ts` (a run's and an order's pick list carry the line's quantity -- the run builder wrote 1 on every line until 2026-10-15 -- and the pick-list API answers it as a number); `costUnreadPayloads.integration.test.ts` (pick-list create/read payloads carry no cost).

Covered: `pullList.integration.test.ts` (the one builder both pick lists use).

Covered: `serviceChecklists.integration.test.ts`:

- setting up a checklist, with every refusal;
- replacing its steps in order;
- switching it off and deleting it;
- applying one: tasks in step order, due on the store's calendar (a time zone whose day differs from UTC's when the test runs);
- refusing a second copy, a switched-off or unknown checklist, or an unknown case;
- copies outliving edits and deletes;
- who may set up and who may apply;
- the database's CHECKs.

Not covered: two Apply requests racing. The test database's pool has one connection, so the requests run one after the other with or without the lock.

Covered: `stockDelivery.integration.test.ts` (part delivery, the handover after it, a stop completed once, over-delivery refused, a failed stop back in the pool); `returnPickupStop.integration.test.ts` (scheduling once, kept off the pull list and picks, completion is not a handover, a failed pickup scheduled again); `deliveredLines.test.ts`; `deliveryRunStatus.integration.test.ts` (an open stop holds the run open, a failed stop does not, a planning run cannot be completed); `stockTruck.integration.test.ts` (the run's truck: loaded from the bay, delivered from first, a failed stop's units aboard until unloaded, no completion with anything aboard).

Covered: `dispatchPool.integration.test.ts` (the rest of a part delivery back on the board, Ready to Deliver and Add Stop's list; assigning it from the board uses its waiting appointment and only once; a new order gets a new appointment; Days Waiting from the last receipt, the order date, or not on record; `?driver=me`; a run's pick lists; Awaiting Delivery's key and goods count); `readySince.test.ts`; `driverRun.test.ts`.

Gaps: zones and findOrCreatePlanningRun in `deliveryService.ts` have no tests. Pencil-in endpoint has no tests.

## Data Cleanup

An early cleanup migration (not part of this repository's migration history) removed a few test DELIVERY appointments and PLANNING delivery runs created during dispatch-board development.

## Customer Service Sheet importer (`/admin/import/service-cases`, 2026-05-26)

Cutover bridge for the team's Excel-based customer-service workflow. Until the Google Form intake is rewired directly into the ERP, the operator periodically uploads the latest `.xlsx` export of the team's customer-service workbook and the importer syncs deltas into `ServiceCase` + `ServiceCaseNote`.

**Sheets read**: `C.S. In process` (active), `C.S. Completed` (closed), `Repair`. Every other tab (the form-intake and delivery-scheduling tabs) is skipped (intake-only + different domain shape).

**Idempotency**:

- Each row's idempotency key is `cs-sheet:` + sha256(name + orderno_raw + sheetName), stored on `ServiceCase.externalSourceId` (unique). The Timestamp cell is intentionally NOT in the hash — pre-2026-05-27 it was, and the change to remove it produced hundreds of duplicate case-pairs (see Recovery + Fallback below).
- **Two-step lookup on re-import** (added 2026-05-28): the orchestrator first tries `findUnique({ externalSourceId: row.rowKey })` (fast path). If that misses, it falls back to a content match — same `customerId`, same `salesOrderId`, same `itemDescription`, same lowercased `summary` prefix — and on a hit UPDATES the case's `externalSourceId` to the current rowKey so the next import takes the fast path. Without this, any future rowKey schema change would produce dups again.
- Each threaded cell comment becomes a `ServiceCaseNote` keyed by `cs-sheet-note:content:` + sha256(rowKey + utcDay + text). **Content-based, NOT GUID-based** (changed 2026-05-28 after audit found thousands of duplicate note rows). Background: the original key was `cs-sheet-note:{commentGuid}` because Excel-native threaded comments have stable global GUIDs. The Customer Service Sheet lives in Google Sheets, however, and **Google REGENERATES the threaded-comment GUIDs on every .xlsx export** — so every re-import landed the same physical comment under a new key and dedup never fired. The content-based key collapses re-imports of the same (case row, calendar day, text) to a single note even when the source GUID churns. Same-day edits that change the text get a new key (intentional — treated as a new comment). The hash format `sha256(rowKey + "|" + YYYY-MM-DD + "|" + text)` truncated to 24 hex chars MUST stay in sync between `threadedNoteKey()` in `lib/runServiceCaseSheetImport.ts` and the SQL in `20260528c_dedupe_service_case_notes`.
- **Date precedence** for the case's `created` ("Opened" date in the UI) AND for the synthetic initial-issue note (revised 2026-05-27 per owner direction _"the open date should be the same as the earliest date in the comments"_):
  1. **earliest threaded comment date** — wins when comments exist. The Timestamp cell is unreliable in real-world spreadsheets (Y2K-style typos, future dates, blanks) while the comment `dT` attributes come from Excel's threaded-comment GUIDs and are accurate.
  2. **`row.timestamp`** (Timestamp / Start Date cell) — used only when the row has no comments.
  3. **`now()`** — last resort, when neither signal exists (e.g. Repair sheet rows with no Timestamp column AND no comments).
- The initial-issue cell text becomes a single synthetic note with key `cs-sheet-note:initial:{rowKey}` — but **only when one of the first two signals exists**. When the row has neither comments nor a Timestamp, the initial-issue note is SKIPPED rather than fabricated with `now()`. The initial-issue TEXT is still surfaced on the case's `summary` field. Origin: user-reported 2026-05-27 — _"the initial date for the comments is showing today's date for a lot if not all the imported services."_
- On re-import, if a row no longer resolves to a real source date, any pre-existing initial-issue note (left over from a buggy prior import that stamped it with `now()`) is **deleted** so the UI stops showing the wrong date. Threaded-comment notes are never touched.
- **Invariant (owner direction 2026-05-27)**: an initial-issue note's `created` is NEVER newer than the case's earliest threaded comment. The initial-issue text IS the form-submission content that opens the case; it logically predates any follow-up commentary. Pinned by the integration test `invariant: initial-issue note's created is NEVER newer than the earliest threaded comment` in `runServiceCaseSheetImport.integration.test.ts`.
- **Recovery for already-imported wrong-dated rows**: migration `20260527b_backfill_service_case_initial_note_dates` is a one-time UPDATE that pulls any cs-sheet initial-issue note (and the matching `ServiceCase.created`) BACK to the earliest threaded comment on the same case. Idempotent — re-running on already-correct data is a no-op. Touches only cs-sheet rows; native ERP cases are untouched. Apply once on prod to fix existing data without forcing an operator re-import.
- **Recovery for the rowKey schema-change duplicates**: migration `20260528b_merge_service_case_dupes` walks every dup group (keyed by customerId + salesOrderId + itemDescription + LOWER(LEFT(summary,80))), keeps the case with `MAX(id)` (the latest import — it has the current rowKey AND the 2026-05-27 backfilled `created`), moves all notes / tasks / emails onto it (the `ServiceCaseNote.externalSourceId` unique index collapses redundant threaded comments naturally), and deletes the older copies. Idempotent — re-running picks up zero groups. Touches only cs-sheet rows. **Audit against the 2026-05-28 backup**: about half the cs-sheet cases were duplicates and were dropped, along with their redundant notes. Apply once on prod, then the content-fallback lookup above keeps it from recurring.
- **Recovery for the GUID-churn duplicate notes**: migration `20260528c_dedupe_service_case_notes` walks every cs-sheet note group keyed by (caseId, UTC day, normalized text), keeps the OLDEST id, relabels its `externalSourceId` to the new content-based key, and deletes the rest. **Audit against the 2026-05-28 backup**: more than half the cs-sheet notes were duplicates and were dropped. Idempotent. Apply ONCE before any new import.
- **Backfill `created` + `resolvedAt`** (migration `20260528d_backfill_service_case_resolved_at`): two clamps on cs-sheet cases. (1) Force `created = MIN(note.created)` when notes exist — closes a gap in the 2026-05-27 backfill that left a few hundred cases with `created = 2001-01-02` (Excel-epoch artifact from corrupt Timestamp cells) untouched because the original condition was `created > min_created` and 2001 < 2025. (2) Set `resolvedAt = MAX(note.created)` for closed cases with NULL resolvedAt — without this, imported Completed cases never populate the Service KPIs resolution-time stats. Both clamps are sanity-bounded: when the resulting duration would be negative OR exceed 5 years, `resolvedAt` stays NULL (the case is still visible in the queue but excluded from the KPI math). Same bound enforced by `computeResolvedAt()` in `runServiceCaseSheetImport.ts` on every future import.
- `ServiceCase.externalSourceLastSeen` is bumped on every touched case; the admin page surfaces MAX(lastSeen) as "Last sync".

**"Last Action" column** (`/service` list view): computed server-side as `max(case.created, latest note.created)`. Intentionally excludes `case.updated` — Prisma's `@updatedAt` bumps that on every re-import, which collapsed every imported row's "last action" to today. The computation lives in the pure helper `lib/serviceCaseLastAction.ts` so the bug shape can't sneak back in via the type signature (the helper doesn't accept an `updated` field). The cell also renders a one-line preview of the most-recent comment text (via `summarizeNoteText` in the same helper file — collapses whitespace, truncates at 100 chars on a word boundary, returns null when empty so the UI skips the line). Hover for the full text + author. Origin: owner direction 2026-05-28 — _"maybe we see the last comment on the cases page too?"_

**Status mapping**: `Service Call` and `Needs Attention` are seeded as new `ServiceCaseStatus` rows by migration `20260526_service_case_external_source`. `Replacement on Order` maps to existing `Waiting on Vendor`. `Completed` and the Completed tab map to `Completed`. Anything unrecognized falls back to `Open` — operator reclassifies in the UI.

**Match strategy**: customer by phone (digits-only tail) → email (case-insensitive) → last-name + first-initial. Sales order by the order-number token extracted from the raw cell, with rewrite-suffix (`- A`) tried after exact-match misses. Designer by `StaffMember.displayName` + `aliases` + first-name disambiguation. Empirical match rate against prod: most sales orders and most customers matched (slash-couples and business names dominate the misses; surfaced on the unmatched list for operator review).

**Native UX**: imported cases land at `/service/cases/[id]` indistinguishable from native-created cases. `caseNumber` uses a `CSI-` prefix so import-vs-native is obvious at a glance. The detail page falls back to `ServiceCaseNote.authorDisplayName` (snapshot from the original threaded comment) when the author can't be resolved to a current `StaffMember`, so notes from former staff still attribute correctly.

**Key files**:

- `lib/serviceCaseSheetImport.ts` — pure parsers + matchers (xlsx unzip, person.xml + threadedComment*.xml decoders, status mapper, sales-order token extractor, row-key hasher, author resolver)
- `lib/runServiceCaseSheetImport.ts` — orchestrator (taxonomy caches, customer/order matching, upserts, dry-run accounting, initial-issue note date-precedence + stale-cleanup)
- `lib/serviceCaseLastAction.ts` — pure helpers for the `/service` list view's "Last Action" column. `computeLastActionAt` computes `max(case.created, latest note.created)` and intentionally does NOT take a `case.updated` parameter. `summarizeNoteText` produces the truncated one-line comment preview rendered below the relative time.
- `pages/api/admin/service/import-sheet.ts` — POST endpoint (multipart, `dryRun` flag, gated on `admin.data`) + GET endpoint for last-sync status. Refusals are 4xx that say what to fix (since 2026-11-21): no file, or a file of a type the `CSV_XLSX` preset drops, is `400 "Upload a .csv, .xlsx or .xls file."` (`noFileMessage()`); a file over the preset's size limit, or a second file, is a `413` that says the limit; an empty file is `400 "The file is empty."`; and a body the parser can't read as a form (one cut off on its way) is `400 "The upload couldn't be read. Send the file again."` (`uploadRefusal()` in `lib/secureUpload.ts`). Until then each reached the catch and was a 500 whose body was the thrown or parser's own message ("No file uploaded", or formidable's wording of its option and byte counts). Anything else is a 500 "The service sheet import failed.", logged.
- `app/(dashboard)/app/admin/import/service-cases/ServiceCasesImportView.tsx` — admin UI with file picker, dry-run toggle (default on), results panel, unmatched list with copy-as-TSV

**Cutover path**: once the operator is happy with the data + the team works natively in the ERP, the Google Form intake rewires to call a new `POST /api/service/cases/from-intake` endpoint (Phase 2, not in this PR). The importer stays around for occasional historical refreshes.

---

Last verified: 2026-12-12 (Ready to Deliver, the planner's cards, the board's "On a run", a run's page and the driver's screen); 2026-11-21 (who opens the dispatch pages and may use the dispatch and service routes, and Left open); the rest 2026-10-21
