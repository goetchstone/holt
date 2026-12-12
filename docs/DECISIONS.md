# Decisions

Why the codebase is shaped the way it is.

**Read this before proposing a structural change.** Most entries here record a
question that was already argued, decided, and paid for. Re-opening one is
sometimes right — the world changes — but do it knowing what the original
trade was, not by accident.

Each entry gives the decision, the alternative that was rejected, the reason,
the cost accepted, and where the decision is _enforced_ (a doc is a suggestion;
a trigger, a hook, or a tripwire test is a decision that cannot be un-made by
forgetting).

---

## 1. One organization per deployment; no shared-database multi-tenancy

**Rejected:** one database serving many tenants, scoped by `organizationId`.

**Why:** every deployment runs its own database, so the cross-tenant IDOR class
simply cannot occur — there is no foreign tenant's row to reach. The real
security boundaries here are role gates on mutations, capability tokens on
public surfaces, and the deployment perimeter.

**Cost accepted:** each customer needs its own instance and its own backups.
Shared-DB SaaS would first require `organizationId` on ~40 retail-core models
plus scoping on every query — a large, all-or-nothing migration.

**Enforced by:** architecture (separate databases). Models born in the
white-label layer (CMS, bookings, tickets, invoices) _do_ carry
`organizationId`, so the door stays open without retrofitting the newer work.

**Source:** [`docs/TENANCY.md`](TENANCY.md)

---

## 2. Returns are sales in reverse, not shrinkage

**Rejected:** booking returns as inventory loss.

**Why:** a return reverses a sale — debit Sales and Tax, credit Cash — and then
either restocks the item or writes it off. Treating every return as shrinkage
misstates both revenue and inventory.

**Cost accepted:** the imported POS returns carry no restock/writeoff flag,
so they book on a **named default** (restock) rather than a real disposition.
That assumption is made visible rather than silent: an _Unclassified Returns_
report lists every return booked on the default so an accountant can adjust it.

**Enforced by:** three named code paths (`CLASSIFIED_RESTOCK`,
`CLASSIFIED_WRITEOFF`, `UNCLASSIFIED_DEFAULT_RESTOCK`) — greppable, not an
implicit fallthrough — plus real-DB tests in `generateSalesJournal`.

**Source:** [`docs/domains/returns.md`](domains/returns.md),
[`docs/domains/accounting.md`](domains/accounting.md)

---

## 3. Voided-order reversal journal entries: deliberately not built

**Rejected:** auto-generating a reversing JE when a posted day turns out wrong.

**Why:** the daily-summary model already handles voids and returns natively via
the sign-flip in decision #2. The remaining case — "Day 1's JE was wrong, we
noticed on Day 5" — is rare and requires accounting judgment. The right tool is
the accountant entering a correcting journal entry in QuickBooks, not an
auto-generated guess.

**Cost accepted:** a manual step in a rare case.

**Why it's here:** this is the entry most likely to be "helpfully" re-added.
Don't. It was dropped on purpose, 2026-04-28.

**Source:** [`docs/domains/accounting.md`](domains/accounting.md) gap table (B2)

---

## 4. Cut over by parallel run and measured drift, not by big bang

**Rejected:** flipping from the legacy POS to Holt on a chosen date.

**Why:** the cutover criterion is _evidence_, not a calendar — Holt and the
legacy system both process the same days, and `scripts/parallel-run-compare.cjs`
compares daily revenue, tax, cash and order counts. **Zero drift over a
sustained window** is what earns the switch.

**Cost accepted:** running two systems in parallel for weeks, and building the
comparison tooling before getting any user-visible benefit from it.

**Enforced by:** the comparison script exits non-zero on drift, so the criterion
is machine-checkable rather than a judgement call.

**Source:** [`docs/DEPLOYMENTS.md`](DEPLOYMENTS.md)

---

## 5. Reporting invariants are enforced by tests, not discipline

**Rejected:** documenting the rules and trusting reviewers to apply them.

**Why:** three bugs kept recurring across reports — totals inflated by cancelled
lines; rows silently dropped because a `not:` filter on a nullable column skips
NULLs; `netPrice` (a line total) multiplied by quantity. Each was found in
production more than once.

**Cost accepted:** new aggregation code must follow a house pattern that is
occasionally more verbose than the obvious query.

**Enforced by:** `__tests__/reports.cancelledLineFilter.test.ts` scans every
aggregation site and fails CI when a filter is missing. The rule cannot be
forgotten, only deliberately removed.

**Source:** [`docs/domains/reporting.md`](domains/reporting.md)

---

## 6. Payment immutability lives in the database, not the application

**Rejected:** guarding deletes in application code.

**Why:** a completed payment is a financial record. Application guards are
bypassed by scripts, migrations, and console access; a database trigger is not.

**Cost accepted:** a rule that lives outside the TypeScript codebase, so it is
less discoverable — mitigated by an integration test that exercises the trigger
directly.

**Enforced by:** Postgres trigger, covered by
`__tests__/integration/paymentDeleteImmutability.integration.test.ts`.

**Source:** [`docs/domains/accounting.md`](domains/accounting.md) (B6)

---

## 7. Buyer drafts link to real POs by empirical join, not a stored foreign key

**Rejected:** persisting a draft→PO foreign key when the order is placed.

**Why:** the POS splits a partial receive into a fresh PO with no parent
reference, so a stored link goes stale the moment a receive splits. One draft PO
can span N real POs and vice versa; the empirical `productId` join expresses
both directions without a schema change.

**Cost accepted:** the link is recomputed rather than looked up, and it is a
heuristic rather than a guarantee.

**Note:** the _historical_ import direction is different — it is 1:1 and uses a
real unique FK, because idempotency there wants an exact indexed lookup. Same
domain, opposite decision, for a documented reason.

**Source:** [`docs/domains/buyer-drafts.md`](domains/buyer-drafts.md) (Slice 6.7)

---

## 8. Feature modules ship off by default

**Rejected:** every deployment getting every module.

**Why:** Holt is one codebase serving different businesses. A furniture retailer
should not see email-authentication tooling; a services firm should not see
consignment. Twelve modules default to `false` and are enabled per organization.

**Cost accepted:** every new module needs a flag and a gate, and features are
invisible until someone turns them on.

**Enforced by:** `lib/featureCatalog.ts` — flags default `false`, and gated
routes 404 rather than render, so an unconfigured module is indistinguishable
from one that does not exist. `FEATURES` is now derived from the module
manifest (`lib/modules/registry.ts`, see `docs/domains/modules.md`), which
also adds a `category` so niche/single-tenant modules stay hidden from the
Settings toggle grid even before anyone flips them on — but the flag
contract itself (key, default, 404-on-off) is unchanged.

**Source:** `app/src/lib/featureCatalog.ts`, `app/src/lib/modules/registry.ts`

---

## 9. Payments resolve by recorded fact, not current configuration

**Rejected:** routing all processor calls to whichever provider is active.

**Why:** two different questions get asked. _"Who should take this new payment?"_
is an operator choice. _"Who handled this existing payment?"_ is history, read
off the payment row. If an organization switches processors, every previously
captured payment must still refund through the processor that actually took the
money.

**Cost accepted:** two resolvers instead of one, and an unrecognised processor
throws instead of falling back — a loud failure rather than a wrong refund.

**Enforced by:** `getActiveProvider()` vs `getProviderForPayment()`, with tests
that switch the active provider and assert historical payments do not follow.

**Source:** `app/src/lib/payments/`

---

## 10. The legacy archive is deliberately inert

**Rejected:** importing legacy records into the live tables.

**Why:** archived history should be readable without being reachable. It carries
no foreign keys into live data and is loaded once, so no live query can
accidentally join it and no live write can corrupt it.

**Cost accepted:** archived data cannot participate in current reporting.

**Source:** [`docs/domains/legacy-archive.md`](domains/legacy-archive.md)

---

## 11. CVE suppressions expire

**Rejected:** permanent ignore entries for advisories that do not apply.

**Why:** a suppression is a claim about the world ("we install a patched build
from the vendor's CDN, so the version string is misleading"). Claims go stale.
Every entry in `osv-scanner.toml` carries an `ignoreUntil`, so an expired
suppression _blocks a push_ and forces someone to re-verify the reasoning
against the current tree.

**Cost accepted:** periodic re-review work, and occasional surprise when an
expiry lands mid-task.

**Proof it works:** on 2026-07-24 the xlsx suppressions expired and blocked a
push. Re-verification confirmed the rationale still held; the entry was extended
with the re-review recorded. The alternative — a permanent ignore — would have
silently carried a stale claim indefinitely.

**Source:** [`app/osv-scanner.toml`](../app/osv-scanner.toml)

---

## 12. Rules live where they cannot be forgotten

**Rejected:** a long document of conventions.

**Why:** three enforcement strengths, matched to the rule. A **skill** is a
reminder ("comments explain why, not what"). A **hook** is a gate ("don't push
with failing checks"). A **tripwire test** is a CI failure ("this aggregation
must filter cancelled lines"). Putting a hard rule in a soft place means it gets
read once and forgotten.

**Cost accepted:** enforcement has friction, and occasionally blocks work that
was actually fine.

**Source:** [`docs/FRAMEWORK.md`](FRAMEWORK.md)

---

## 13. Deployment facts are config, never code

**Rejected:** hardcoded mapping literals (`AXPER_TO_STORE_LOCATION`,
per-vendor payment code maps), and the obvious alternative of a
database-only admin UI with no file representation.

**Why:** a fact about _a_ deployment compiled into _the_ product means every
deployment that adds a store forks a TypeScript file. But database-only
configuration is not reviewable, not diffable, and not reproducible across
environments. So: a checked-in YAML/JSON file is the authoring and review
surface, database rows are the runtime store, and an admin GUI is a second
door onto the same rows that exports back to a file. Both doors share one zod
schema, so they cannot drift.

The boundary that makes this safe to accept from a pull request, an upload, or
a form: **a preset selects behaviour from a fixed catalog and can never supply
behaviour.** It may name a `runnerKey` that already exists in the compile-time
registry; it may not define what that runner does. No expression language, no
conditionals, no computed values — the transform vocabulary is six fixed keys.
A config DSL is a remote code execution surface wearing a config file's
clothes.

**Cost accepted:** two surfaces to keep in sync (mitigated by the shared
schema and a YAML/JSON parity test), and a reconcile-to-desired-state apply
that deletes rows a file no longer mentions — which is correct for GitOps and
surprising the first time you see it.

**Source:** [`docs/domains/config-presets.md`](domains/config-presets.md)

---

## 14. The sale always wins; the discrepancy becomes back-office work

**Rejected:** blocking a sale when stock is short, and requiring a manager
override to oversell.

**Why:** a furniture store sells floor models, special orders, and things
arriving next week. Inventory is also routinely wrong in small ways — a
mis-tagged item, a mis-counted bin. If a cashier has scanned it, it is in front
of them and the customer is standing there. Refusing the sale to protect a
number is the wrong trade every time. So `allocate` commits whatever exists,
records the shortfall, and never throws.

But "never block" is only half the rule. The discrepancy is real and somebody
should see it, so it lands in `InventoryException` -- one open row per order
and product, which closes itself when the order comes to hold what it needs,
grouped with a suggested fix in Reports > Oversold -- rather than a toast the
cashier dismisses. Made-to-order lines are excluded, because a
queue full of the normal case is a queue nobody reads — the same reasoning that
rate-limits error alerts in `errorRecorder.ts`.

**Cost accepted:** on-hand can go negative in effect, and the queue needs
somebody to actually work it. Both are better than a register that argues with
a customer.

**Source:** [`docs/domains/inventory.md`](domains/inventory.md)

---

## 15. It has to start, and CI has to prove it

**Rejected:** trusting lint, typecheck and 2,985 unit tests as evidence that
the application works.

**Why:** none of them ever started the app. A missing env var, a bad migration,
or a module that throws on import passed green. Separately, a clone could not
reach a running system at all — four independent walls, each discoverable only
by hitting it. `npm run setup` collapses the path to one command and
`scripts/smoke.sh` proves it end to end: boot, ready, a real NextAuth login as
a seeded user, an authenticated page, and an API read that fails if the
database is migrated but not seeded.

The smoke test earned this entry immediately: enabling a production build to
boot over http surfaced that `NODE_ENV=production` sets a `__Secure-` cookie
while `getToken` reads the plain name from the http scheme — valid session,
307 from every guarded page. A build-only check calls that green.

**Cost accepted:** a slower CI job, and a documented `ALLOW_INSECURE_NEXTAUTH_URL`
escape hatch — narrowed to loopback so it cannot become "we turned the check
off in prod".

**Source:** [`app/scripts/smoke.sh`](../app/scripts/smoke.sh)

---

## 16. "No source system" is an adapter, not a null

**Decided:** every deployment has a `SourceAdapter`, and the shipped default is
a real one named `none` that imports nothing and says so.

**Rejected:** treating "this deployment doesn't import from anywhere" as an
absent configuration — a null adapter id, a disabled module, an unreachable
route.

**Why:** before the seam, the only answer to "where does data come from" was
the POS adapter. A deployment that had never heard of the POS still got
its import route, its admin page and its failure modes, and the honest state
"we key everything natively" was indistinguishable from "the POS,
misconfigured." A cron pointed at such a deployment failed nightly and paged
whoever owned the alert, for working exactly as intended.

Making it an adapter also collapses the branching: no caller asks whether a
source exists. `getActiveSourceAdapter()` always returns something with
`runImport` and `checkReadiness`, and the no-op case reports success with a
message rather than an error.

The same reasoning sets the module-off behaviour: a configured adapter whose
module flag is off resolves to `none`, because switching a module off is how an
operator disables a feature and it would be perverse for that to start throwing
at 06:10. An id the build does not know still throws — that is a wrong image,
and silently importing nothing is the worst available response.

**Cost accepted:** one more `AppSettings` column and a migration that backfills
from the `legacyPosImport` flag, plus a deprecated `/api/automations/gmail-import`
alias kept alive until every deployed crontab is repointed.

**Source:** [`docs/domains/source-adapters.md`](domains/source-adapters.md),
[`app/src/lib/adapters/index.ts`](../app/src/lib/adapters/index.ts)

---

## 17. `StaffRole` and `StaffMember.roleId` coexist for a release

**Rejected:** dropping the `StaffRole` enum in the same change that introduced
`Role` / `RolePermission`, and making `StaffMember.roleId` required.

**Why:** 335 Pages Router API routes gate on the enum through
`requireAuthWithRole([...])`. Dropping it means converting all 335 in one
change, which is a flag day: every route's authorization changes at once, the
diff is unreviewable, and any single mistake is a hole nobody can see among the
other 334. The nullable FK is what lets a route move on its own — `requireAuthWithRole`
and `requirePermission` read the same staff row, apply the same impersonation
and bootstrap rules, and disagree about nothing except which question they ask.
A route converts, its tests prove it, and the other 334 are untouched.

Nullable rather than required for the same reason at the row level: a staff
member created by a code path written before the column exists gets
`roleId = null`, and `requirePermission` falls back to
`permissionsForBuiltInRole(staffMember.role)`. The alternative — a required
column — makes every staff-creation path a prerequisite of the first
permission check, which is the flag day again, one layer down.

The migration backfills `roleId` for every existing staff member by joining
`Role.key = StaffMember.role::text`, so the two representations agree on day
one and nothing changes for anyone.

**Cost accepted:** two ways to say what someone is, for one release. That is a
real cost — the enum can be edited without the FK following, and vice versa —
so the correspondence is a tripwire rather than a convention:
`__tests__/rolePermissionSchema.test.ts` fails if the eight `BUILT_IN_ROLES`
keys and the eight `StaffRole` values ever stop being the same set in either
direction, and the migration itself `RAISE`s rather than leaving a staff member
unlinked. Removing the enum is its own later change, after the sweep.

**Also decided here:** the `"*"` wildcard is `Role.grantsAllPermissions`, a
boolean, not 45 `RolePermission` rows. Materialising it would freeze the
Owner's grants at seeding time, so the next release that adds a permission
would silently leave the Owner without it — a 403 whose cause is a data
migration nobody ran.

**Enforced by:** `__tests__/rolePermissionSchema.test.ts` (both-directions
tripwire, migration scan), `__tests__/permissionDecision.test.ts` (the
impersonation and bootstrap rules survive the move),
`__tests__/integration/rbacFoundation.integration.test.ts` (real DB).

**Where it stands:** the counts above are from the day this was decided. The
route sweep since moved nearly every route onto a permission key; what still
gates on a role list is named in `__tests__/fixtures/role-array-api-routes.txt`
(held by `apiRolePermissionRatchet.test.ts`, which lets it shrink and never
grow) and in `lib/auth/pagePermissions.ts`. Those gates still need the enum.

**Source:** [`docs/domains/staff-auth.md`](domains/staff-auth.md),
[`app/src/lib/auth/permissionCatalog.ts`](../app/src/lib/auth/permissionCatalog.ts)

---

## 18. Holt owns its stock; the POS import is a client of the ledger

**Rejected:** a per-store "import mode" flag that hands a store's stock to the
POS file, and letting the import write positions directly.

**Why:** Holt is standalone. On a live site the POS stock file is a one-time
opening load; the owner's daily import exists for testing. So the import is
one more writer through `lib/inventory/ledger.ts` like a receipt or a sale:
`planImportSync` turns the file into one physical target per place (aliased
rows summed, zero rows honoured, products a covered place no longer lists set
to zero) and `applyImportSync` sets free stock to physical minus what is
already committed to orders. A sale's commitment survives the file, the
journal records every change, and a second run writes nothing. A store-level
mode switch would have been a setting that exists only for the testing setup,
and two writers with different rules for one balance.

**Cost accepted:** while the daily test import runs, a place the file covers is
reset to the file each day, natively received stock included. Floor flows are
tested on `holt_demo` or with the import paused.

**Enforced by:** `__tests__/importSync.test.ts`,
`__tests__/integration/stockImportSync.integration.test.ts`, the single-writer
tripwire (`stockWriterTripwire.test.ts`) and the suite-wide ledger drift check.

**Source:** [`docs/domains/inventory.md`](domains/inventory.md)

---

## 19. A return never holds up the customer

**Rejected:** a return status machine where putting the piece back
(`RESTOCKED`) or writing it off (`WRITTEN_OFF`) is the step that finishes the
return.

**Why:** owner direction, 2026-10-16: the customer's return is processed and
done; what happens to the piece is the store's job. So RECEIVED puts the piece
into the store's returns place (owned, not for sale) and records where; the
return can be inspected and closed at once. A per-store returned-stock queue
lists every piece still waiting, and putting it back or writing it off is
recorded on the return (`restockedAt` / `writtenOffAt`) apart from its status.
The journal generator classifies a return by that recorded disposition first.
A store that wants returns sellable at once points its returns place at a
sellable place; the place's type is the whole setting.

**Cost accepted:** a closed return can still have a piece in the queue, so
"closed" no longer means "dealt with" for stock. The queue, and its count on
the warehouse dashboard, is where that shows.

**Enforced by:** `__tests__/integration/stockReturns.integration.test.ts`.

**Source:** [`docs/domains/returns.md`](domains/returns.md),
[`app/src/lib/inventory/returnStock.ts`](../app/src/lib/inventory/returnStock.ts)

---

## 20. A native return books as its own order

**Rejected:** negative lines (or an edited quantity) on the original order.

**Why:** the original order's recognition is keyed to its own invoice date.
Negative lines on it would reverse the sale on the day the sale was recognised,
not the day the goods came back, and every revenue report would quietly rewrite
that earlier day. Imported POS returns already book as a separate RETURNED
order of negative lines (the B3 path), so a native return does the same
(`lib/returns/bookReturn.ts`): one negative line for what came back, the
restocking fee as a positive line, an invoice dated the return day when the
original was invoiced, and refunds written against it. The original order is
never rewritten; what it still owes is paid first, from the return, as store
credit spent on it.

**Cost accepted:** a return is two orders, the original and its own, and
reports that list orders show both (a RETURNED order is in
`SALES_REVENUE_STATUSES`, rule 47). A return booked against an original that is
invoiced only later is not reversed in the journal; tracked in
`docs/domains/returns.md`.

**Enforced by:** `__tests__/integration/returnMoney.integration.test.ts` (the
return day's journal balances with no plug), `returnOrderEditProblem` on every
order and line edit route.

**Source:** [`docs/domains/returns.md`](domains/returns.md) "Returns money".

---

## 21. Holt counts by place; the store-grain count stays for the cutover

**Rejected:** replacing the store-grain count (`PhysicalInventoryCount`,
`Reconciliation`) with the place count, and counting natively at store grain.

**Why:** every unit has a place, so a count has to say which place it speaks
for. Without that, posting it cannot know which place's stock is wrong. A count
of one place says either "this is everything here" (PLACE: not counted means
not there) or "these products, nothing else" (PRODUCTS). Counting needs
`inventory.count`. Posting changes the books, so it needs `inventory.adjust`,
and moves the difference as ADJUST movements. The store-grain flow compares
Holt with the POS (snapshot, scan, variance, reconcile) while a store is cut
over. Retiring it now would remove that check before the cutover is done.

**Cost accepted:** two count flows. The old one keeps whole-number columns, so
it truncates a part roll (tracked in `ROADMAP.md` → "Handheld floor").

**Enforced by:** `__tests__/countDifference.test.ts`,
`__tests__/integration/stockCount.integration.test.ts`.

**Source:** [`docs/domains/inventory.md`](domains/inventory.md) → "The handheld floor"

---

## 22. Boxes are evidence, never a quantity

**Rejected:** stock per box, and receiving a manufacturer's box UPC as a unit.

**Why:** owner design goal: item quantity is the only quantity. A sofa that
ships in three boxes is one unit, and `Product.boxesPerUnit` is the only box
fact stored. A box label's scan proves part of a unit is here. Whatever does
not make a whole unit is an incomplete set: one unit, owned, held in quarantine
with a note naming the missing boxes. A manufacturer's UPC repeats on every
box, so a multi-box product is counted only through Holt's own box labels.

**Cost accepted:** a unit missing a box counts as one unit owned (in
quarantine). On-hand reads one where the floor has part of a sofa; the box note
is where that shows.

**Enforced by:** `__tests__/boxes.test.ts`,
`__tests__/integration/handheldReceive.integration.test.ts`, and
`stockPick.integration.test.ts` (an incomplete set is never loaded).

**Source:** [`app/src/lib/inventory/boxes.ts`](../app/src/lib/inventory/boxes.ts)

---

## 23. A part delivery is not the handover

**Rejected:** recording the order as delivered (`deliveredAt`, FULFILLED) at the
first stop that delivered anything; and a FAILED stop status (removed
2026-08-25).

**Why:** `deliveredAt` is the handover fact (`lib/fulfilment/handover.ts`). A
commission plan that counts on delivery windows on it (`lib/commissionSales.ts`),
and the order turns FULFILLED with it. Recording it while a sofa is still in the
warehouse pays commission and closes the order early. So a part delivery moves only the units
that went and raises `fulfilledQty`, and the last units are the handover. A
stop that could not be done is an attempt, not an outcome. It comes off the
run, its appointment goes back in the dispatch pool, and the reason goes on the
order.

**Cost accepted:** an order delivered in parts counts as delivered when its
last piece arrives, not piece by piece.

**Enforced by:** `__tests__/integration/stockDelivery.integration.test.ts`,
`__tests__/integration/handover.integration.test.ts`.

**Source:** [`app/src/lib/fulfilment/stops.ts`](../app/src/lib/fulfilment/stops.ts)

---

## 24. A vendor's lead time dates a PO; an unknown one dates nothing

**Rejected:** a default lead time (a "typical" six weeks, say) for a vendor
nobody has set one for, so that every PO carries an expected date.

**Why:** an expected date is a promise a buyer plans against and a customer is
quoted from. A default would put a confident, invented date on every PO raised
against a vendor nobody has set up, and those POs would read as on time until
the day they read as late. With no lead time on file the PO has no date, which
the Delivery Planner shows as "No ESD" -- exactly the row a buyer has to chase.

**Cost accepted:** a deployment that never fills in lead times sees no expected
dates on special-order POs until vendors confirm them.

**Enforced by:** `__tests__/vendorLeadTime.test.ts`,
`__tests__/integration/specialOrderLeadTime.integration.test.ts`.

**Source:** [`app/src/lib/vendorLeadTime.ts`](../app/src/lib/vendorLeadTime.ts)

---

## 25. A run's truck is a place of the run's own, not the vehicle's

**Rejected:** one place per vehicle, persistent, labelled like any other place;
and leaving loaded units at the loading bay on the books until they are
delivered.

**Why:** a loaded unit is on the truck, and a stop that could not be done
brings it back on the truck. At the bay on the books, it read as there while
it was on the road. A vehicle is the obvious owner of that place, but a place
belongs to one store and a vehicle moves between sites, and a vehicle's runs
overlap on the books: tomorrow's run can be loaded before today's is closed.
A place per vehicle would mix their loads. Then "is this run's truck empty?"
or "what does this run unload?" would have to be worked out from the journal,
since a failed stop leaves the run. With a place per run (one per store it
loads at), each of those questions is just the stock at the run's own places.
So loading moves the bay's units aboard, a delivery draws from the truck
first, a failed stop's units stay aboard, and the run is not completed until
they are unloaded to a bay.

**Cost accepted:** a truck place is made for every run that loads, and retired
(inactive) when the run completes, so the table grows by about one row per
run. People never see them in Warehouse > Locations. A failed delivery left
aboard overnight for the next day's run on the same vehicle is unloaded and
loaded again on the books.

**Enforced by:** `__tests__/integration/stockTruck.integration.test.ts`.

**Source:** [`app/src/lib/fulfilment/truck.ts`](../app/src/lib/fulfilment/truck.ts)

---

## 26. Stock is valued at an average landed cost; the split is the store's

**Decided 2026-10-30 (owner, GAP-02).**

- **One cost.** Each product keeps an average landed cost: the running average
  of its receipts, each at its PO line's unit cost plus its share of the PO's
  charges (freight, duty, crating).
- **What reads it.** It values stock and is the cost a new sale takes. Catalog
  cost (`baseCost`) stays the vendor's price, which retail is figured from and
  a PO orders at.
- **The split.** How a charge is split across lines (by value, by quantity, or
  by cubic volume) is the store's choice in Settings, by value unless set
  otherwise. The buyer can pick another split for one charge.

**Rejected:**

- **Charges on receipts only.** Margins would not include freight.
- **Cost layers (FIFO).** A layer per receipt, consumed in order, is more exact
  but far heavier than a store's books need.
- **Overwriting `baseCost` with landed cost.** Retail is figured from
  `baseCost`, so freight would leak into prices.
- **A fixed split.** How freight is billed differs by vendor and store; the
  owner wants it configurable (`docs/domains/purchasing.md`).

**Cost accepted:**

- A charge entered after the goods sold has no stock to land on. The amount is
  reported back and does not restate those sales.
- Taking a receipt back reverses its units out of the average at the cost they
  came in at. When later moves make that arithmetic impossible, the average
  stands.

**Enforced by:** `__tests__/integration/landedCost.integration.test.ts`,
`__tests__/lib/purchasing/landedCostShared.test.ts`.

**Source:** [`app/src/lib/purchasing/landedCost.ts`](../app/src/lib/purchasing/landedCost.ts),
[`app/src/lib/purchasing/landedCostShared.ts`](../app/src/lib/purchasing/landedCostShared.ts)

---

## 27. A session ends by its own expiry, set from the last activity

**Decided 2026-10-31 (GAP-27).** The idle time is the store's: Settings →
Automatic sign-out, 5 to 720 minutes or off. It defaults to 15 minutes, the
strict choice (owner: "This should be some sort of config").

- **Enforced by the token.** The session JWT's `exp` is set to its
  `lastActiveAt` plus the idle time plus a 2-minute grace. Every reader refuses
  an expired token, so no gate checks the idle time itself.
- **Activity is a person.** `lastActiveAt` moves at sign-in, and when the
  browser reports typing, tapping or the mouse (at most once a minute). A
  background request never moves it.
- **The browser warns.** A minute before the time runs out it asks "Still
  there?", then signs out and returns to the same screen after sign-in.

**Rejected:**

- **An idle check in each gate.** That means checks in requirePage,
  requirePermission, requireAuthWithRole, the tRPC procedures and every route
  that reads the session itself, and a gate added later would need to remember
  one. Rule 42 is about exactly this: a guard on one path is no guard.
- **NextAuth's sliding `maxAge` alone.** Every request re-issues the token, and
  screens poll (notifications, the home page, the Up Board). A screen left open
  would keep itself signed in forever.
- **A server-side session table.** It would mean a database read on every
  request, and a second source of truth beside the JWT.
- **A lock screen asking for a PIN instead of signing out.** Not asked for, and
  heavier. Sign-out is what "automatic logoff" means.

**Cost accepted:**

- The browser and the server keep separate clocks. The grace keeps the server
  later than the browser, so the warning always gets its minute.
- A screen left open as a display is signed out too. Such a store chooses a
  longer time or turns sign-out off.
- Lowering the time takes effect at each session's next request, not at once.

**Enforced by:** `__tests__/integration/idleLogoff.integration.test.ts`,
`__tests__/lib/auth/idleLogoff.test.ts`.

**Source:** [`app/src/lib/auth/sessionToken.ts`](../app/src/lib/auth/sessionToken.ts),
[`app/src/lib/auth/idleLogoff.ts`](../app/src/lib/auth/idleLogoff.ts),
[`app/src/components/auth/IdleLogoff.tsx`](../app/src/components/auth/IdleLogoff.tsx)

---

## 28. A quote commits only the floor stock it holds; an order commits everything

**Decided 2026-11-01 (owner, GAP-16).** "We can put it on a quote and part of
the quote if it is floor stock can be hold until x date, and again a config
would set the max allowed because who am I to tell anyone how to run their
business."

- **On hold is a quote line.** Staff hold a floor-stock line of a quote for its
  customer through a day they choose. While held, its units are committed to
  the quote, so nobody else sells them. There is no separate hold record:
  the commitment is the ledger's existing owner, the sales order.
- **Nothing else on a quote commits.** A line with no hold, or one whose day
  has passed, commits nothing. Before this, every quote committed every line
  with no end.
- **An order commits everything.** A quote becoming an order (its first payment,
  or a status change) commits every line through one function,
  `promoteQuoteToOrder`.
- **The store sets the longest hold** (`AppSettings.quoteHoldMaxDays`, 0 to 365
  days; 0 = quotes hold nothing). It ships at 3, the strict end.
- **What isn't stocked never commits.** A category with `trackInventory` off
  has no stock, so asking for some would only raise a false shortfall (GAP-21).
  A made-to-order one-off product was in this bullet too until 2026-11-02;
  it is now an item like any other (DECISIONS 34).

**Rejected:**

- **A separate hold record beside the stock.** A second home for "these units
  are spoken for" would drift from the ledger, and every reader of free stock
  would need to subtract it (principle 6).
- **Quotes committing everything, with an expiry.** A quote would still keep
  stock it never meant to hold for days. And a hold would be the default, where
  the owner described it as something staff choose.
- **A fixed hold length.** How long a store holds a piece is its own call.

**Cost accepted:**

- A register sale commits at its first payment, seconds after it is written.
  Another register can sell the last unit in between; the later sale records a
  shortfall, as any oversale does.
- A hold ends with the hourly sweep, so a piece goes back on sale within the hour
  after its last day ends, not to the minute.

**Enforced by:** `__tests__/integration/quoteHolds.integration.test.ts`,
`__tests__/lib/sales/quoteHoldsShared.test.ts`.

**Source:** [`app/src/lib/sales/quoteHolds.ts`](../app/src/lib/sales/quoteHolds.ts),
[`app/src/lib/sales/quoteHoldsShared.ts`](../app/src/lib/sales/quoteHoldsShared.ts),
[`app/src/lib/inventory/orderInventorySync.ts`](../app/src/lib/inventory/orderInventorySync.ts)

---

## 29. A floor sample is a place, not a flag on a unit

**Decided 2026-11-01 (GAP-15).** A store marks the places its samples sit in as
`DISPLAY`, a type in `lib/inventory/locationTypes.ts`. Stock there is owned and
counted but not free, so nothing draws it. The one exception is a take-with sale
at its own store, which draws it last: the customer carrying the sample out.

- **Stock is kept by place, not by unit** (`lib/inventory/ledger.ts`). A sample
  is the piece in a display, and moving it out of the display is how it becomes
  stock to sell. That is an ordinary move, recorded in the journal.
- **The store chooses its displays.** A sales floor whose pieces are stock to
  sell, such as lamps and rugs, stays `FLOOR` and behaves as before.

**Rejected:**

- **Making every `FLOOR` place behave this way.** That is stricter, but floor
  accessories would stop counting as sellable until a store re-typed those
  places.
- **A per-unit sample flag.** It would need a column on every stock row and a
  rule in every reader of free stock. A place type is already read by the one
  free-stock predicate.

**Cost accepted:** a sample sold for delivery needs a move out of display first.
The register has no "sell this sample" choice yet (ROADMAP GAP-15).

**Enforced by:** `__tests__/integration/stockSetAside.integration.test.ts`,
`__tests__/allocationScope.test.ts`.

**Source:** [`app/src/lib/inventory/locationTypes.ts`](../app/src/lib/inventory/locationTypes.ts),
[`app/src/lib/inventory/allocation.ts`](../app/src/lib/inventory/allocation.ts)

---

## 30. A service checklist is copied onto a case, not linked to it

**Decided 2026-11-01 (owner chose task checklists, GAP-11).** A checklist is
the steps a kind of service job takes, set up by the store in Settings ›
Service. Applying one to a case copies each step into one of the case's tasks,
due its days after today on the store's calendar. From then on the tasks are
the case's own.

- **Editing a checklist changes no case already given it.** A case's tasks are
  the record of what that job needed. A checklist edited next month shouldn't
  rewrite them.
- **The task remembers its checklist** (`ServiceTask.checklistId`), only so a
  case isn't given the same one twice. Deleting the checklist clears it.

**Rejected:**

- **Tasks that follow the checklist live.** Tasks already ticked off or
  re-dated would change under the people working them.
- **Applying by case type automatically.** In the option the owner chose, staff
  apply one. A case type and a job don't line up one to one either. It is in
  ROADMAP as a later choice.
- **Emails from a case** (the other reading of "templates"). The owner chose
  checklists. `ServiceEmail` stays unused, in ROADMAP.

**Cost accepted:** a step fixed in a checklist isn't fixed on cases already
given it. Staff edit those tasks by hand.

**Enforced by:** `__tests__/integration/serviceChecklists.integration.test.ts`.

**Source:** [`app/src/lib/service/checklists.ts`](../app/src/lib/service/checklists.ts)

---

## 31. An item can have more than one vendor; a purchase order has one

**Decided 2026-11-01 (owner, GAP-22).** The roadmap asked for "distributor
records, for a line bought through another company". The owner: the store
doesn't tell the brand from the company it buys through, and its buyers "do not
even know what a distributor is". Instead, "an item could have multiple
vendors", and "a po is always linked to a single source", which may be a brand
or a company selling several.

- **The item's own vendor** (`Product.vendorId`) stays as it is: the vendor for
  pricing, price books and sales reports.
- **Its other vendors** are `ProductSource` rows, each with that vendor's item
  number and cost.
- **A PO's vendor may order an item** that is its own or that lists it as
  another vendor, under that vendor's number and at its cost. One function
  decides it, `buyingTerms`, and every path that puts a product on a PO asks it.

**Rejected:**

- **A distributor as its own kind of record** (a vendor "bought through"
  another, or a separate "sent to" on the PO). It names a difference the store
  doesn't make, and each brand's POs would still be split by brand.
- **One PO ordering from several vendors at once.** The owner: one source per
  PO. (A PO to a company that sells several lines may still hold items whose
  own vendors differ; it is ordering them all from that one company.)
- **Moving an item's own vendor to whoever it is bought from.** Pricing, price
  books and sales reports read the own vendor, and would move with it.

**Cost accepted:** special-order POs are still raised to each item's own
vendor; routing one through another vendor isn't built (ROADMAP GAP-22).

**Enforced by:** `__tests__/integration/productSources.integration.test.ts`.

**Source:** [`app/src/lib/purchasing/productSourcesShared.ts`](../app/src/lib/purchasing/productSourcesShared.ts)

---

## 32. A merged vendor's name stays behind; a clash refuses rather than guesses

**Decided 2026-11-02 (GAP-22).** Not put to the owner as a question; the #79
report described the plan (keep the old name for imports, refuse clashes,
naming each) before this was built.

Duplicate vendors come from imports that spell a vendor two ways, so merging
two must keep the import from making the duplicate again.

- **The merged vendor's name becomes an earlier name** (`VendorAlias`) of the
  vendor kept. Every lookup of a vendor by name goes through one module,
  `lib/vendors/vendorByName.ts`, which finds the kept vendor by it. A vendor's
  own name wins over an earlier one, and the vendor screen won't add a vendor
  under an earlier name.
- **Everything filed under the merged vendor moves**, in one transaction, and
  the vendor is deleted. `VENDOR_REFERENCES` lists every table that names a
  vendor and what a merge does with it.
- **It refuses rather than choose** when both vendors hold a record the
  database keeps one of per vendor (a style number, a price list's name), when
  an item would list a vendor twice, when only one takes consignment, and when
  a commission rule names the merged vendor. Each refusal names what clashes.
  Same-named collections fold together, since a collection is only a name.
- **The kept vendor keeps its details and pricing**, and takes from the merged
  one only details it lacks (contact, terms, lead time, minimum order, code);
  the merged vendor's notes are added to its own.

**Rejected:**

- **Rewriting the import files' names or making every import "fuzzy".** A file
  spells what the old system spelled. One lookup that knows the earlier names
  covers every import.
- **Choosing one of two clashing records** (keeping the kept vendor's style
  1010 and dropping the other's). Each carries prices and history; dropping one
  silently changes what an item costs.
- **Moving or nulling a commission rule for the merged vendor.** Moving it
  widens it to the kept vendor's items; nulling it (the foreign key's SET NULL)
  widens it to every vendor. Either changes what someone earns without anyone
  deciding to.
- **An undo.** The merged vendor is gone. Forgetting an earlier name (vendor
  screen, admin.data) is the way back for imports: the next one that spells it
  makes a new vendor.

**Cost accepted:** most clashes have no screen to renumber, rename or remove
one of the pair yet (styles, price lists, price dimensions, fabrics, programs,
components; option groups do, on the pricing options screen), so those merges
stay refused until one exists (ROADMAP GAP-22).

**Enforced by:** `__tests__/integration/vendorMerge.integration.test.ts`,
`__tests__/vendorMergeCoverage.test.ts` (every table naming a vendor is listed),
`__tests__/vendorNameLookups.test.ts` (no vendor found or made by name
elsewhere).

**Source:** [`app/src/lib/vendors/mergeVendor.ts`](../app/src/lib/vendors/mergeVendor.ts),
[`app/src/lib/vendors/vendorByName.ts`](../app/src/lib/vendors/vendorByName.ts)

---

## 33. A scanned reorder files each vendor's lines on its open draft PO

**Decided 2026-11-02 (GAP-19), by the owner.** Asked how POs should come out
of a buyer scanning items to reorder, and what to do when the vendor already
has a draft for the store, the owner chose "a draft per vendor" and "add to
that draft".

- **Scan anything, one PO per vendor.** Each scanned item goes to its own
  vendor, or to another vendor it is bought from (DECISIONS 31) when the buyer
  picks one on that line. Saving files each vendor's lines on its own PO,
  because a PO has one vendor.
- **The vendor's newest open draft for the store takes them.** An item already
  on that draft adds to its line, which keeps its cost; anything else is a new
  line at what the item costs from that vendor. A draft that was sent, has had
  goods received against it, is a vendor return, or ships elsewhere is left
  alone, and a new draft is made instead. A line raised for a customer's order,
  or a cancelled (zero) line, is never added to.
- **The buyer still sends it from the desk.** The handheld writes drafts only;
  the PO screen reviews, prints and emails them as for any draft.

**Rejected:**

- **Choosing the vendor first, one scanning session per PO.** It refuses
  every item the vendor doesn't sell, so a walk down a floor of mixed vendors
  is several walks.
- **A new draft every session.** A reorder list built over several walks
  would be several drafts for one vendor, to be combined by hand.

**Enforced by:** `__tests__/integration/scanOrder.integration.test.ts`.

**Source:** [`app/src/lib/purchasing/scannedOrder.ts`](../app/src/lib/purchasing/scannedOrder.ts)

---

## 34. What isn't stocked is its category's call; a made-to-order item is an item

**Decided 2026-11-02 (GAP-21), by the owner.** Asked what receiving does with an
item whose category doesn't track inventory, and what happens when a category is
switched off while it holds stock, the owner chose "record it, stock nothing"
and "allow it, stock stays visible". On made-to-order pieces: "an item is an
item no matter if it was speciall made to order or not"; a custom one is on a
PO until it arrives, and if its order was cancelled "it is stock like anything
else".

- **Not stocked means one thing: a category with Track Inventory off.** Its
  items never go on the books. The ledger refuses units arriving from outside
  for one (`postMovement`, `NotStockedError`), so no path can add them.
- **Receiving records it and stocks nothing.** The receipt counts toward the PO
  line so the PO closes, and says so itself (`ReceivingRecord.intoStock`), so
  taking it back takes nothing out whatever the category says later (rule 60).
- **Switching a category off keeps the stock it has.** Counts, hand edits and
  the import can take it down, never up; nothing removes it on its own.
- **A made-to-order item is an item.** It allocates like any other: short on the
  Oversold report until its PO arrives committed to the order, and a spare one
  is stock a sale takes. `Product.madeToOrder` stays as a record of where the
  product came from, read by nothing in stock.

**Rejected:**

- **Refusing to receive an item that isn't stocked.** The PO line could never
  close without cancelling it or changing the item's category.
- **Refusing to switch a category off while it holds stock.** Moving an item
  with stock into such a category would have to be refused too, on every path
  that sets a product's category, the product import among them.
- **Made-to-order lines never drawing stock (2026-11-01 to 2026-11-02).** It
  kept custom orders off the Oversold report, but a piece whose customer
  cancelled after it arrived could never sell down: a sale of it took nothing,
  and it sat on the books until counted out.

**Enforced by:** `__tests__/integration/unstockedItems.integration.test.ts`,
`inventoryOrderWiring.integration.test.ts` and `quoteHolds.integration.test.ts`.

**Source:** [`app/src/lib/inventory/stocked.ts`](../app/src/lib/inventory/stocked.ts)

---

## 35. An order's disclaimer is a copy of the store's; its flags are the store's own

**Decided 2026-11-03 (GAP-07), by the owner.** Offered the store's own flags and
disclaimers, set up in Settings, as the recommended options, the owner answered
"Yes configurations". No fixed set of either ships.

- **A disclaimer on an order is a copy.** Adding one copies its text onto the
  order (`SalesOrderDisclaimer.text`), as a service checklist is copied onto a
  case (30). It is what the customer was given. Rewording the
  store's disclaimer next month changes no order that has it; deleting it
  leaves the text.
- **It changes only before handover.** While the order is a quote or an order.
  After that it is what the customer took the goods under.
- **A flag is a live label.** Renaming or recolouring the store's flag changes it
  on every order, because a flag says what the order needs now ("Call before
  delivery"), not what was agreed. One that orders carry is switched off, never
  deleted, so they keep it.

**Rejected:**

- **Disclaimers that follow the store's text live.** A disclaimer reworded after
  a sale would reprint the customer's invoice with words they never saw.
- **Typed per order.** The owner chose the store's list. A typed one-off can be
  added later as its own disclaimer, if a store asks.
- **A fixed set of flags.** Every store's words differ ("Balance due on
  delivery", "White glove").

**Enforced by:** `__tests__/integration/invoiceTools.integration.test.ts`.

**Source:** [`app/src/lib/sales/orderDisclaimers.ts`](../app/src/lib/sales/orderDisclaimers.ts),
[`app/src/lib/sales/orderFlags.ts`](../app/src/lib/sales/orderFlags.ts)

---

## 36. A copied order is the same goods at today's prices

**Decided 2026-11-03 (GAP-07), by the owner** ("Today's prices", the recommended
option). Duplicating an order makes a new quote.

- **Today's prices.** A catalog item at its retail now. A custom or configured
  item is its own product, made at the price it was sold at, so that is its
  price.
- **No discount comes across.** A copied discount would be one nobody approved
  under the store's discount policy (GAP-06, pos.md "Discounts and manager
  approval"). Staff give it again, and the policy decides.
- **The goods and who they are for, nothing that happened.** Lines, options,
  notes, the customer, the store and the delivery come across. Payments, holds,
  flags, disclaimers, order notes and history don't. A "Sold as-is" disclaimer
  or a "Balance due" flag belongs to the sale it was put on.
- **Priced by the register's own functions.** A copy is the same cart rung up
  today, to the cent, tax and the zone's delivery fee included.

**Rejected:**

- **Prices as written.** It would carry each line's discount past the policy.
- **Copying flags and disclaimers.** They describe the original sale, not the
  goods.

**Enforced by:** `__tests__/integration/invoiceTools.integration.test.ts`
("duplicating an order").

**Source:** [`app/src/lib/sales/duplicateOrder.ts`](../app/src/lib/sales/duplicateOrder.ts)

---

## 37. A split sale records its shares; splitting it is a reassignment

**Decided 2026-11-03 (GAP-07).** "Choosing the split share at the POS", built on
the owner's standing rules: how a store runs this is configuration, and policy
ships at its strictest (memory, 2026-10-29 and 2026-10-30).

- **The order records the share.** `SalesOrder.splitPercent` is the salesperson's
  share of a split sale, 1-99; the partner gets the rest. It is written when the
  split is made, from the store's `AppSettings.defaultSplitPercent` (50 to
  start) unless staff choose another. A change to the default moves no sale
  already split, so a payout locked last month and recomputed today agree
  (rule 60's reasoning: route by what was recorded, not by what is configured
  now).
- **One rule credits it.** `creditShare` in `lib/commissionSplit.ts`; nothing
  else in the code knows what a split is worth.
- **Splitting is a reassignment.** It moves commission, so at the register and
  on a quote it takes "Reassign salesperson", the permission that already
  governed changing it on the order. Managers hold it by default; a store grants
  it to other roles.

**Rejected:**

- **Reading the store's default live for every split order.** Changing the
  setting would rewrite every past split's credit, under payouts already locked.
- **A nullable share meaning "the default".** Two meanings for one column; the
  column defaults to 50 instead, which is what every split before it was.
- **Anyone at the register may split.** A split moves commission between two
  people; the strict default is the reassign permission, and the store can widen
  it.
- **Both partners credited 100%.** Some businesses do it, but it is a different
  rule (credit is not shared), not a share. Not asked for.

**Enforced by:** `__tests__/integration/splitShare.integration.test.ts`, and the
`SalesOrder_splitPercent_range` / `AppSettings_defaultSplitPercent_range` CHECKs.

**Source:** [`app/src/lib/commissionSplit.ts`](../app/src/lib/commissionSplit.ts)

---

## 38. A handover recorded by mistake is undone by reversing its own record

**Decided 2026-11-03 (GAP-07).** Offered "a permission, managers by default,
refused once commission on the order is paid out" as the recommended option,
the owner answered "Yes configurations", read as yes to it. The order reopens,
its units come back where they left from, still committed to it, and the
delivery goes back to the dispatch pool.

- **A handover records what it changes.** `OrderHandover`: the dispatch status
  and each open line's fulfilled quantity before it, and its stop. Every unit
  it moves points back at it (`StockMovement.orderHandoverId`). The undo
  reverses exactly that, and the record keeps who undid it and why.
- **Only the latest handover.** A part delivery before it was its own stop,
  confirmed as it happened.
- **A truck's units go to a loading bay.** A finished run's truck places leave
  service, so a unit that left from one comes back where an unloaded truck
  puts it.
- **The status buttons can't reopen a handed-over order.** Only the undo can,
  so the stock always comes back with it.

**Rejected:**

- **Reopening by status.** That is what the buttons did. It left the goods
  off the books while the order read as open.
- **Reversing every delivery on the order.** It would bring back units a
  correct part delivery left with the customer.
- **Finding the handover's movements by time or reason.** Part deliveries move
  the same products with the same reason. A recorded link can't be mistaken.
- **Undoing handovers recorded before the record existed.** There is nothing
  to say what they moved. They are refused, and a count corrects the stock.

**Enforced by:** `__tests__/integration/undoHandover.integration.test.ts`.

**Source:** [`app/src/lib/fulfilment/undoHandover.ts`](../app/src/lib/fulfilment/undoHandover.ts)

---

## 39. Customer messages are the store's to switch on and word; Holt only decides when they're due

**Decided 2026-11-03 (GAP-13).** Offered the recommended options (each message
on or off with its own wording, the order link in every message, one opt-out
for all of them, the review invitation a store-set number of days after
handover), the owner chose all four, then added "All configurations": every
choice about how a message behaves belongs to the store.

- **Every message starts off.** A store switches on the ones it wants, and
  only events after that send. Turning a feature on must not mail every
  customer about last month.
- **The kinds are code; the store's row only configures them** (rule 62). The
  event, its timing rule and its placeholders are fixed per kind. Wording is
  plain text with placeholders the kind can fill, checked when it's saved.
- **Each event is recorded once, sent or not.** The row is the dedupe and the
  history. A skipped message says why, and is not retried when the customer
  adds an email later.
- **A late message isn't sent at all.** A reminder goes on its day or not, and
  nothing goes more than a week late. Old news by email is worse than none.
- **Its own settings, not the service desk's Email Templates.** Those are a
  library staff pick from by hand on a service case. These are tied to an event
  and carry timing, so they don't fit the same table.

**Rejected:**

- **A hook in each write path** (receiving, dispatch, handover) that queues
  the email. Each path would need the same opt-out, dedupe and on/off checks
  (rule 42), and the timed messages (the reminder, the review invitation) have
  no write to hook at all. One scan of recorded facts covers every path,
  including ones not written yet.
- **On by default with the suggested wording.** It would mail a deployment's
  customers the moment it upgrades, in words nobody there chose.
- **A store-written template language.** Conditionals in a stored string are
  logic in config (rule 62).

**Enforced by:** `__tests__/integration/customerMessages.integration.test.ts`,
`__tests__/lib/messages/customerMessages.test.ts`, and the unique
`CustomerMessage.dedupeKey`.

**Source:** [`app/src/lib/messages/due.ts`](../app/src/lib/messages/due.ts),
[`docs/domains/email.md`](domains/email.md)

---

## 40. Holt texts only with consent on record, and a STOP belongs to the number

**Decided 2026-11-04 (GAP-12).** The owner asked for texting through a third party,
Twilio first, behind a provider seam, and for store-facing choices to be settings
with strict defaults ("All configurations").

- **Consent is a recorded fact, and strict by default.** `Customer.smsConsentAt` and
  `smsConsentBy`, ticked on the customer form. A phone number on a record isn't
  consent, so nobody is texted without it, and every message starts as email.
- **A STOP is on the number, not the customer** (`SmsOptOut`). That's what the
  provider blocks. Customers share numbers, and the phone is free text typed on each
  record, so a per-customer flag would miss the next record with that number.
- **Accepted isn't delivered.** SENT means Twilio took it. Delivery reports set
  `deliveredAt` or turn the row FAILED, because an unregistered US number's texts are
  accepted, then blocked (error 30034), and a store would otherwise never find out.
- **Each message's text has its own wording.** A text can't be an email with the markup
  off: it's billed by length.
- **Every text says how to opt out,** unless the store's own wording does.
- **No fallback between channels.** A message set to text, for a customer who hasn't
  agreed, doesn't quietly become an email. It's recorded as not sent, with the reason,
  on the order page, and staff can act on that.

**Rejected:**

- **Twilio's SDK.** Twilio's docs advise it for validating signatures. Holt sends one
  REST call and checks one HMAC, as the Square webhook already does, and the SDK is a
  large runtime dependency for that. The check is pinned to the worked example Twilio
  publishes, and to its SDK's handling of repeated parameters.
- **A column for a normalized phone on the customer.** Nothing else needs it, and it
  would be a second home for the number (rule 6). A number is read into E.164 when it's
  used.
- **Filling in a default country** for a number with no country code. It's only read as
  North American where the store's locale says so (rule 63).

**Enforced by:** `__tests__/integration/smsProvider.integration.test.ts`,
`__tests__/lib/sms/sms.test.ts`, and CHECKs holding queued and opted-out numbers to
E.164.

**Source:** [`app/src/lib/sms/consent.ts`](../app/src/lib/sms/consent.ts),
[`docs/domains/sms.md`](domains/sms.md)

---

## 41. A reorder point is a level per store, and a draft doesn't count toward it

**Decided 2026-11-04 (GAP-14).** No owner question was needed: it's a store's own
number, and off until set, as "All configurations" says.

- **Per product per store.** Each store or warehouse stocks for itself, so a level
  across all stores together would call a store fine because another has plenty.
- **Free stock plus sent POs, against the level.** The rows are the allocator's free
  stock and stock POs to this store. A customer's special-order line doesn't count: it
  is spoken for, and counting it would hide the shortage it creates.
- **A draft doesn't count, but isn't suggested twice.** A draft isn't on its way, and
  one left unsent shouldn't silence the warning. The item stays listed until the PO
  goes, showing what's on the draft, and only what the draft doesn't cover is
  suggested.
- **Below the level, not at it.** "Keep at least 3" is satisfied by 3.
- **Ordering reuses the scanned-order filing** (`saveScannedOrder`), so a list and a
  scanner can't file lines two ways.
- **One daily list, by the existing cron.** A message per item would train people to
  ignore it, and a list only goes when something is low.

**Rejected:**

- **Fields on `Product`.** They can't say different numbers for different stores.
- **A nullable store for a chain-wide level.** It's a nullable column in a unique key
  (rule 64), for a level nobody has asked for.
- **Counting drafts as on order,** as the Buyers report does. That report describes
  stock; this one tells someone to act, and an unsent draft is what they'd act on.

**Enforced by:** `__tests__/integration/lowStock.integration.test.ts`,
`__tests__/lib/purchasing/lowStockShared.test.ts`, and CHECKs holding the level and
least order above zero.

**Source:** [`app/src/lib/purchasing/lowStock.ts`](../app/src/lib/purchasing/lowStock.ts),
[`docs/domains/purchasing.md`](domains/purchasing.md)

---

## 42. How old stock is, and what it was worth, read back from the journal (2026-11-04)

**Decided:** Age comes from the stock journal, assuming the oldest sold first, so
what's still here is the newest in. It's counted from when units came onto the books,
and a move between places doesn't restart it. An opening balance or import is reported
as "at least" that old, and units no arrival accounts for are reported as having no
record, in no bucket. Value on a past day is the journal's quantity at today's cost,
labeled as that on the screen. A day before the journal gets no number.

**Why:** the journal is the one record that says when stock moved, and it's already
checked against the balance after every integration test. Nothing records which unit
is which, or what a product cost last year, so these are the strongest claims the
evidence supports. A confident number that's wrong by a believable margin would
survive indefinitely (principle 2), so each report says where its claim stops.

**Rejected:**

- **Age from the last sale.** That's Inventory Health's dead stock, a different
  question. It stays as it is. A sofa received last week that has never sold is dead
  by that measure and new by this one.
- **Age from purchase order lines.** It misses returns, counts and opening stock, and
  it would be a second idea of what's on hand beside the ledger (rule 6).
- **A cost history, added now to value past days.** It can only start from today, so
  it wouldn't answer any past date yet. It's recorded in `ROADMAP.md`.
- **Allowing `occurredAt` on `postMovement`.** A route that could date movements could
  rewrite what the books held on any past day. The seed gets its own named function,
  and a tripwire keeps it out of `src/`.

**Enforced by:** `__tests__/integration/inventoryReports.integration.test.ts`, which
holds Inventory Value to Inventory Health as of today, and Aged Stock plus committed
units to the same units on hand; `AGE_EFFECT`, a `Record` over every journal reason;
`__tests__/stockWriterTripwire.test.ts`.

**Source:** [`app/src/lib/reports/agedStock.ts`](../app/src/lib/reports/agedStock.ts),
[`app/src/lib/reports/inventoryValue.ts`](../app/src/lib/reports/inventoryValue.ts)

---

## 43. A tag's price is what the register charges, and cost goes on it only in code (2026-11-04)

**Decided:** A sale tag's price is the product's retail, and its was price is a field on
the product. A tag's coded cost uses letters the store picks, and prints nothing until it
has. A law tag's wording is the store's template, with a text field on the product for the
part that varies. Printing while receiving is one at a time unless a person chooses
otherwise, remembered per person. A tag named for a store prints only at that store.

**Why:** a tag is a promise to a customer. If it could show a price the register doesn't
charge, the two would disagree on the showroom floor, so there's only one price. The owner
said to make printing one at a time or in a batch the user's choice, and that they prefer
one at a time so they can match products (2026-10-29). What the law asks a tag to say
depends on where the store is, so it's a deployment fact (rule 61).

**Rejected:**

- **Typing a sale price when printing.** The tag would promise a price the register doesn't
  know. Scheduled sale prices that drive tags remain GAP-06.
- **A built-in law tag.** Holt doesn't know each state's law, and would be wrong for
  someone. The demo's template is a sample.
- **A remembered default in the browser.** It wouldn't follow a person to the next device.
- **Falling back to any printer loaded with the size.** The tag would come out in another
  building, where nobody is matching it to a piece.
- **Fetching a picture from another address.** A tag could be made to call out to one.

**Enforced by:** `__tests__/integration/tags.integration.test.ts`, which reads the bytes a
stand-in printer receives over TCP; `__tests__/tagFields.test.ts`; CHECKs on the key, the
was price, the photo size and the print mode.

**Source:** [`app/src/lib/labels/productTag.ts`](../app/src/lib/labels/productTag.ts),
[`docs/domains/printing.md`](domains/printing.md)

---

## 44. Holt doesn't store cards (2026-11-04)

**Decided (owner):** Holt never saves a customer's card. If keeping a card on file ever
comes up, the processor holds it, Stripe or whichever a store uses, and Holt holds at most
the processor's own reference.

**Why:** a processor already does this job, and holding card data isn't work Holt should
take on. This is also why `lib/payments/types.ts` models no saved cards.

**Rejected:**

- **A saved-card table, tokens included, as part of card readers (GAP-03).** The roadmap
  had saved cards waiting on that item. They're off it.

Recurring payments need a stored card, so they'd be the processor's job too. The owner
hasn't ruled on them directly, so that's a reading and not a decision.

**Enforced by:** nothing in code: there's no card column to guard. It's recorded so a design
pass doesn't reopen it.

**Source:** `lib/payments/types.ts`, the roadmap's GAP-26.

---

## 45. What a salesperson keeps belongs to the client, and a note isn't contact (2026-11-05)

**Decided (GAP-36):** salespeople keep what they know about a client on a `ClientProfile`,
one per customer, and in notes that follow the client.

- **A note isn't contact.** Writing down "summer home on the lake" doesn't mean anyone
  reached them. Notes never move days-since-contact or clear a due follow-up. Every reader
  of "last contact" skips them (`lib/interactionSources.ts`).
- **A client note follows the client; a manager's note stays on its quote.** `NOTE` shows on
  all their quotes, and `MANAGER_NOTE` is about the quote it was written on.
- **Assigning a client sets `primaryDesignerId` and nothing else.** Who an order was credited
  to is history, and commission reads it.
- **The form's lists are the store's**, in Settings, with suggestions to start from. An answer
  already on a client survives its choice being removed, because a store tidying a list
  shouldn't blank out or block saving a client's record.
- **Warehouse, Dispatch, Installer and Marketing can read a customer but not this.** A
  client's budget and how likely they are to close aren't needed to deliver a sofa. It takes
  `customer.write` or `sales.lead`.
- **A salesperson's name is matched whole.** The linked id comes first. With none, the text
  must equal their name or an alias. Substring matching let "Ann" archive "Anna Reyes'"
  quotes (`docs/tenant-literal-sweep.md`).
- **Service charges are found by what they are**, the order's `deliveryFeeLineItemId` or a
  product's `serviceType`, not by a line's name.

**Rejected:**

- **Fixed budget, room and timeline lists.** They were measured on one store (rule 61).
- **Opening `GET /api/interactions` to `customer.read`** so the Notes tab could use it. That
  gives every interaction in the store to roles that have no use for them. The tab reads a
  client's history from its own route, under its own gate.
- **Telling service lines from goods by matching "delivery" or "labor"** in the line's name.
  That only works where a store happens to name them so, and misses the rest silently.
- **Authorizing the archive route by `salesPersonId` alone**, as the audit first proposed.
  A quote with no id would show in someone's pipeline and refuse to let them archive it.
  What they see and what they can act on is one rule (rule 42).
- **A second profile for a client's second project.** One per client for now. It's recorded as
  open in `ROADMAP.md`.

**Enforced by:** `__tests__/integration/clientBookRoutes.integration.test.ts`, with a test
that reaches last contact past four notes and one for each role that's kept out;
`__tests__/integration/pipelineClienteling.integration.test.ts`; the CHECK on
`closeLikelihood`.

**Source:** [`app/src/lib/clientProfile.ts`](../app/src/lib/clientProfile.ts),
[`app/src/lib/interactionSources.ts`](../app/src/lib/interactionSources.ts),
[`app/src/lib/clientAssign.ts`](../app/src/lib/clientAssign.ts)

---

## 46. The morning email goes through Holt's queue, and a store turns it on (2026-11-05)

**Decided (GAP-36):** each salesperson can get one email a morning with their follow-ups due,
quotes waiting and past clients worth a call.

- **Off until a store sets an hour.** A new store emails nobody by surprise.
- **Holt's own email queue and cron**, the same way as the low stock alert (DECISIONS 41). A
  store needs nothing beyond the email it has already set up.
- **One day claimed, in one transaction with the queuing.** Two runs at once send one set. If
  queuing fails, nothing went and the next run tries again.
- **Each follow-up belongs to one person**, so one person is reminded: the active primary
  designer, else whoever set the date, else whoever made the latest sale.
- **Suggestions are off until a store sets a lifetime spend.** What counts as a big client
  depends on the store. The other two numbers have defaults a store can change.
- **Anyone can turn theirs off**, on My Clients, without asking a manager.

**Rejected:**

- **Fixed thresholds.** They were measured on one store's history (rules 41, 61).
- **Sending from an outside job with its own mail account.** That's a second way to send email,
  with its own credentials to set up and its own way to fail.
- **Leaving a store's B2B orders out of a client's last purchase by a store name.** That would be
  a deployment fact in code. If a store needs it, it's a setting, and it's recorded as open.
- **A company-address check for staff buying for themselves.** Which domains are the store's own
  is a deployment fact, and Holt has no setting for it. Staff are matched by their own email or
  whole name, so a purchase under another company address reads as a client's.

**Enforced by:** `__tests__/integration/followUps.integration.test.ts`, which includes two runs at
once and a queuing failure; `__tests__/followUpEmailTemplate.test.ts`, including what people typed
arriving as text; the CHECKs on the settings.

**Source:** [`app/src/lib/followUpEmail.ts`](../app/src/lib/followUpEmail.ts),
[`app/src/lib/clientBook.ts`](../app/src/lib/clientBook.ts)

---

## 47. Training is a separate practice copy, and its database's name is what makes it one (2026-11-05)

**Decided (GAP-28):** staff practise on a separate Holt with its own database, not a mode in
the live one. It starts from the demo seed, the store's importers load its real products, and
it never has real customers or orders. Owner's direction, 2026-11-05: "I guess the seeded copy
is practice?", "our importers could get real products even in a seeded test database".

- **Not a mode that reverts.** Reverting the live database would erase real sales made while
  someone practised, and can't unsend a charge or a text.
- **The database's name decides, not an env var or a setting** (`lib/practiceCopy.ts`). A flag
  can disagree with the data. On a live deployment it would hide payments and let Start over
  destroy real data. Lost from a practice deployment, the copy would start sending. A name can't
  drift from the database it names. It's the same doctrine as the seed's guard (rule 59).
- **Credentials are the choke point.** `resolveCredential` returns nothing on a practice copy,
  because nearly everything external already refuses when unconfigured. What bypasses it has its
  own stop, and `__tests__/practiceOutbound.test.ts` fails on anything new (rules 42, 65).
- **The starting point is a second database, not a dump file.** A dump would put the store's
  real costs in a file needing its own protection and volume. Copying a template either finishes
  or leaves nothing, and Start over builds the new copy before dropping the old one.
- **Real products mean real costs, so two things are required.** The seed refuses the demo's
  public password, and the copy needs its own session secret, since a session signed where anyone
  may be an admin must not work on the live app.
- **Label printers stay on.** They only print paper on the store's own network.
- **Tested by a drill, not Jest.** It creates and drops databases, which rule 59 keeps out of
  the test suite, so `npm run practice:drill` runs in CI on throwaway ones.

Rejected: an env var (above); a schema copy inside one database, which can't restore sequences and
triggers as cleanly; a dump (above). → `docs/domains/practice-copy.md`

## 48. A store decides what runs and when, and cron only wakes Holt (2026-11-06)

**Decided (GAP-37):** owner, 2026-11-06: "Any automation should be something the user can
configure." A host's scheduler calls one route every 5 minutes, and Holt decides what's due from
each store's settings at Admin → Automations.

- **Not a cron line per job, as it was.** A store can't edit a server's crontab, and the schedule
  lived in three places that disagreed. The installer's own comments recorded a 20-hour conflict
  over when reconciliation was meant to run.
- **Not a timer inside the app.** It would need no host setup, but every copy of Holt would start
  running jobs by itself, including a local one restored from a live backup. Installing the wake-up
  is a deliberate step, and the screen warns when it's missing.
- **What it starts as:** on if skipping it would quietly hurt the books, stock or email. Off if it
  changes data a store may want left alone, or needs an outside system.
- **Each job offers only the frequencies it can honestly do.** Reconciliation only looks at
  yesterday, so weekly would leave six days unchecked. Email waits for the queue, so daily would hold
  a password reset until tomorrow.
- **Switching one on waits for its next scheduled moment**, so a 4 AM job doesn't run at 2 PM because
  someone ticked a box. A server that was down catches up once when it next wakes.
- **The morning email, low stock list and customer messages keep their settings where they are.** The
  screen lists and links them, so each fact has one home (rule 6).
- **Backups stay in cron.** They run outside the app and shouldn't depend on it being up.
- **Failure reaches someone (rule 65):** the screen and ops alerts both say. The tick answers 200,
  since a retry from cron would only run the job again.

Rejected: an env var per job (a store can't set it); a timer inside the app (above); calling the routes
over HTTP from the tick, which would hit fetch's 5-minute limit on a long import.
→ `docs/domains/automations.md`

## 49. A store shapes its emails with a look and plain words, not a template editor (2026-11-06)

**Decided (GAP-37):** owner, 2026-11-05: "we probably need to be able to configure what he email looks
like." A store sets one look for every email (colour, logo, foot) and each email's subject, heading,
opening and closing, with a live preview.

- **Not an HTML editor.** Plain text with `{placeholders}` can't carry markup or logic (rule 62), can't
  break in a mail client, and needs no knowledge of HTML.
- **Wording can't remove what makes an email work.** Buttons and lists stay the template's, so a store
  can't reword a password reset out of its link.
- **What a store didn't change stays a suggestion.** Only changed fields are stored, so an untouched email
  follows later improvements to the catalog.
- **The look is required by the compiler.** Every template needs it, so a new email can't quietly skip it
  (rule 42).
- **Only a six-digit colour reaches a style attribute,** in the route and in a database CHECK. The settings
  theme's check also takes three digits, which the readable-text calculation can't use.

Rejected: an HTML template per email (a broken email is the store's to debug, and it would be an injection
surface); per-email colours (one store, one look). → `docs/domains/email.md`

## 50. One audit trail that reads every history, not one table that copies them (2026-11-06)

**Decided (GAP-29):** the app has to answer "who did this". About 30 sensitive actions recorded nobody, or
only the last person, and `lib/audit.ts` wrote to a log file nobody in a store can read. So there's one
screen, Admin › Audit Trail.

- **Each history stays where it is.** Order changes stay in `OrderChangeLog`, gift cards in
  `GiftCardTransaction` and so on, and `lib/auditFeed.ts` reads them all and merges them. `AuditEntry` holds
  only what had no history of its own (rule 6).
- **An order's refunds and voids go in the order's own history**, so they show on the order too.
- **An entry has no foreign keys**, so it outlives a deleted quote, which takes its own history with it.
- **Inside a transaction, an entry stands or falls with the action.** Outside one, a failed write is logged
  and doesn't fail what has already happened.
- **Secrets stay out by construction.** Settings by field name, integration keys by provider and field, gift
  cards by id. A barcode spends the card, and this is read on a screen.
- **Who can see it is a permission**, `admin.audit`, starting with the owner and administrators, so a store
  can change it in Roles.

Rejected: a generic wrapper recording every request to every route. It would cover everything at once, but
it can't say what changed, a request body can hold a password, and most of what it caught is noise. Copying
every history into one table: two homes for each fact, and nothing compares them.

Coverage is enforced by `__tests__/auditCoverage.test.ts` (rule 65). → `docs/domains/audit.md`

## 51. A sale is cancelled with its money settled and its PO decided, and only an unpaid quote can be deleted (2026-11-07)

**Decided (owner, 2026-11-06):** "I don't think we should be deleting things... if an order has a payment,
then we would be cancelling the order and either returning the payment or leaving a credit on account. If an
order has no payment but was processed, again it would need to be cancelled, the only thing that might be
deletable is a quote." And: "a sale can be processed without a payment if the store is configured to allow it."

- **Cancelling settles the money first.** Back the way each payment was taken, or all of it as credit on the
  customer's account. A card goes through its processor outside any transaction, so a failure leaves the order
  open, and cancelling again refunds only what's left. Credit happens in one transaction with the cancel.
- **`POST /api/sales/orders/[id]/cancel` is the only way in.** The status route refuses CANCELLED, so the money
  can't be skipped (rule 42).
- **A cancelled sale stays cancelled.** Its money has gone back, so selling it again is a copy, which the order
  screen already does.
- **Only a quote with no payment and no invoice can be deleted.** Everything else keeps its record.
- **Giving money back needs `payment.refund`,** the same key as the refund route, so cancelling isn't a way
  round it. Cancelling with nothing paid needs only `sales.cancel`.
- **Whether a sale can go ahead with nothing paid is the store's call,** `AppSettings.allowSaleWithoutPayment`,
  off by default. A sale with nothing to pay can always go ahead. A payment still going through doesn't count
  as paid.
- **Part of an order gone to the customer can't be cancelled whole.** Its other lines are cancelled, and the
  rest is a return. A payment still going through has to finish or be voided first.
- **A special order has a PO, and the PO decides what can change** (owner, 2026-11-07): "the PO can't be
  acknowledged in order to be able to cancel or change the order. If the po is acknowledged, then we still may be
  able to cancel the order or we may decide to keep the piece and sell it off the floor." Before acknowledgement
  the PO follows the sale. After it, someone with `sales.cancel-acknowledged` decides, and a line's product and
  quantity stay put.
- **A live invoice has to be voided first.** Revenue and sales tax are booked from invoices, and the reversal entry
  for voided orders was dropped, so this is what keeps a cancel from leaving the books wrong.
- **Cancelling also cancels the lines**, so nothing is owed: balances are worked out from lines, and without this a
  refunded order shows its whole total as owed, payable in the portal.

Rejected: voiding a pending payment automatically on cancel. A customer may be paying at that moment, so a
person decides. A reopen button: the money would have to come back too, and that's a new sale.

→ `docs/domains/sales-orders.md`

## 52. A line change that leaves the customer overpaid settles what's over, the way a cancel does (2026-11-07)

**Decided (owner, 2026-11-07):** "Yes, fix that next," on line changes leaving a customer overpaid. It follows
from 51: a change to a sale isn't finished until the money on it is settled.

- **Only what's over goes back,** worked out from what's paid against what's still owed. The line's price isn't the
  number: a customer who paid a deposit may still owe more than the line was worth.
- **The newest payment goes first,** so the first deposit stays on the sale.
- **The store chooses each time,** back the way it was paid or credit on the account, and it needs `payment.refund`,
  the same as a whole-sale cancel. Nothing changes until someone says.
- **The refund goes first, outside the transaction,** since a card can't be taken back if the line then fails. A
  failed refund leaves the line alone. A line that fails after a refund asks nothing more on the next try.
- **Only a change that lowers the line asks.** A raise on a sale that's overpaid some other way isn't the reason for
  it, and shouldn't be held up by it.
- **Money that can't be settled yet stops it,** using the same check as a whole-sale cancel (rule 42): a payment
  still going through, an imported payment with no status, a live invoice, a return tied to the sale.
- **What's gone to the customer is a return,** so that line can't be cancelled or replaced, and its quantity can't go
  below what's gone. Otherwise this would refund goods the customer still has. It holds with no money involved too,
  since cancelling a delivered line gives it away.

Rejected: changing the line and leaving the overpayment for someone to notice. That was the behaviour, and nothing on
the screen said the customer was owed money. Refunding the line's whole price: it gives back money a deposit customer
still owes.

→ `docs/domains/sales-orders.md`

## 53. Ad-hoc reports open by a key, read only what's listed, and say who counts in every total (2026-11-07)

**Decided:** GAP-34 asks for reporting beyond administrators, on service cases and transfers, with grouping, totals
and a pivot. The owner's standing rulings decide the default: who may do what is the store's call, and it ships
strict.

- **One key, `reporting.adhoc`,** that owners and administrators start with and a store grants in Roles. Managers don't
  start with it, because it shows every customer's contact details.
- **The server selects only what's listed.** It used to read every column of a model and rely on the screen not
  asking. Opening it to more roles needed this first. Cost follows View cost, and export follows Export data and goes
  in the audit trail.
- **Every entity states who counts in its totals, and the screen shows it.** Totals over lines leave out quotes,
  cancelled orders, cancelled and replaced lines and zero quantities, and keep returned orders. The list of rows still
  shows everything, since that's a different question.
- **Sales orders and POs total only a count.** A sale's money comes from its lines, so there's one way to get it.
- **Rows are read and added up in JS, up to 100,000, and past that it refuses.** A group can then reach through a
  relation and a month can follow the store's time. A total over part of the rows would read as a total over all of
  them, so it never does that.

Rejected: raw SQL, which the tool has never allowed. Prisma's `groupBy`, which can't group through a relation or by a
month in the store's time. Saved reports and charts: not asked for yet.

→ `docs/domains/tools.md`

## 54. Help lives in the repo as Markdown and is read inside the app only (2026-11-10)

**Decided:** GAP-30. The owner leaned toward help embedded in the product (2026-10-28), and chose "inside the app
only" over also publishing it on every store's site or on the demo (2026-11-10).

- **Articles are Markdown files in the repo,** so each release's help matches its screens and is reviewed with them.
  A list in code says which screens each one explains.
- **A "?" on every screen** opens that screen's article in a side panel, and a Help page lists them all with search.
- **Anyone signed in can read it.** It needs `staff.self`, which every role holds, and it's never public.
- **Every screen without an article is listed,** and the list can only shrink (rule 65). 254 screens start on it.
- **`marked` renders the Markdown, and `sanitize-html` cleans it.** The words are ours, but a link or tag in an article
  still shouldn't be able to run anything in a signed-in session.

Rejected:

- **Help in the CMS,** which a store edits per deployment, so the same screen could get different instructions.
- **A hand-written Markdown subset,** which is a parser to maintain.
- **Bundling the articles into the build,** which needs a loader or a generated file. A copy in the Dockerfile is
  simpler, and a local image build checked it.

→ `docs/domains/help.md`

## 55. Drop ship is a PO addressed to the customer, and receiving it is the handover (2026-11-10)

**Decided (owner):** "as easy as putting that on the po if the vendor allows for it, again not anything huge"
(2026-11-05). Asked how a drop-shipped piece's arrival is recorded, the owner chose receiving the PO as the handover
over receiving it into stock and handing it over separately, and added "once received we assume the customer has it"
(2026-11-10).

- **A vendor setting, and a choice on the PO.** Only a vendor marked as drop shipping offers it, and only on a PO whose
  lines are all for one sale, with a customer address to send it to.
- **The line holds no store stock while it waits,** since its piece never comes through the store. Otherwise it would
  take a floor piece or wait in the Oversold report for a receipt that never stocks anything.
- **Receiving records it without stocking it, and hands those lines over** through the same handover a delivery uses,
  so whatever follows a delivery follows this too. The sale's own delivery method is kept.
- **Taking the receipt back is refused.** The handover is what to undo.

Rejected: receiving into stock and handing over separately, which the owner turned down for the extra step. A new
delivery method value, which would have reached every delivery screen for something that only needs recording on
the handover.

→ `docs/domains/purchasing.md`

## 56. Protection plans get a commission plan of their own, and counting them toward the main brackets is the store's choice (2026-11-11)

**Decided:** GAP-24. The owner: "I think we need to be able to build a plan for the protection plans as a separate
thing, I know some places do this" (2026-11-10). Asked whether those sales should still count toward a salesperson's
main brackets, the owner said "this needs to be a configuration". Asked who a plan is for, they chose per salesperson.

- **Protection plans stay items.** A store puts them in a category, and the plan names that category.
- **A plan of a second kind,** `CommissionPlan.kind = PROTECTION_PLAN`, with one rule for its category. It pays a
  percent of the price or an amount per plan, with optional brackets. Each salesperson can be put on one, and one is
  the default, as with main plans.
- **It goes ahead of the main plan.** The engine's first-match-wins hands it its category's sales. With none set up,
  protection plans pay under the main plan as before.
- **"Also count toward the main brackets" is a setting on the plan, off by default.** When on, those sales move the
  main plan's position without being paid by it. In a pay period that crosses a bracket, the main plan pays its own
  share of the window, so the order things were sold in doesn't change the pay.

Rejected:

- **One commission rate per category inside each main plan,** the first proposal. The owner wanted a plan
  of its own, assignable on its own.
- **Paying counted sales in the order they were sold.** It needs every row walked by date, and a return that lands
  after a lock has no clear place in that order. The share gives one answer whatever the order.
- **A store-wide "protection plan category" setting.** The plan already names its category. A second home for the
  same fact could disagree with it.

→ `docs/domains/commission.md` "Protection-plan plans"

## 57. A gift card is sold as a line on a sale, is a liability until spent, and is never refunded (2026-11-12, amended 2026-12-11)

**Decided:** The owner, 2026-11-11: "everything must be transactional, be on a ledger", and "if we can void
something and the money disappears, that is not good accounting practice". A card is sold "as a line on a sale",
and "the card goes live when the sale is paid in full". On refunds: "Most places will not refund a giftcard ...
this should be a config and then only if unused".

- **A card's balance changes only when money moves**, through `lib/giftCardLedger.ts`, each change in the
  caller's transaction with a signed history row (#117). There is no Void and no Adjust. A card is retired by
  moving its balance to a new card ("issuing a new one using the old one to pay for the new one"), which leaves
  the old one `REPLACED` at $0 with its history.
- **Sold or reloaded as a line on a sale**, paid like any sale, and issued only by the payment that pays the sale
  off to the cent, in that payment's transaction. No card goes live on a deposit.
- **A liability, not revenue.** The card line is owed but isn't Sales, tax, stock or a PO. The sales journal
  moves the money paid for it from the deposit (or receivable) to the gift card liability on the day the card is
  issued, from the card's own ledger row, and takes it back the same way.
- **Refunding a live card is a setting, off by default** (`AppSettings.giftCardsRefundable`, "Refund unused gift
  cards"). On, a card line can be cancelled, or returned once its sale is invoiced, only while the card is unused:
  it holds the line's whole amount and nothing has left it since that line issued or reloaded it. Its value comes
  off the card in the transaction of the money that goes back, and the sale's own refund or credit returns it.

Rejected:

- **Void and Adjust on a card.** Value would appear or vanish with no money behind it.
- **Activating a card with no payment,** and a gift-card sale screen apart from the register. A card would go
  live with nothing paid for it.
- **Booking a card sold as Sales.** It's money the store owes until the card is spent.
- **Refunding any card, or refunding part of a used one.** The owner wants it a store's choice, and then only for
  an unused card; a used card's value has already been given.

→ `docs/domains/pos.md` "Gift cards", `docs/domains/accounting.md` "Gift cards sold on a sale"

**Amended 2026-12-11 (owner): a gift card is never refunded.** From the owner's testing notes: "I don't think
anyone would ever refund a gift card I am not sure that should be an option at all". The setting is gone:
`AppSettings.giftCardsRefundable` is dropped (migration `20261211120000_receiving_logs_and_purchase_journal`)
with its Settings area, Gift cards. This replaces the "Refunding a live card is a setting" bullet above, and
"Refunding any card" stays rejected with no exception for an unused one.

- **Once a card line's card is issued, the line is never cancelled or returned**, and neither is the sale under
  it: the line route's cancel, a whole-sale cancel, a new return and booking a return are each refused by
  `giftCardLineChangeProblem` (`lib/sales/giftCardLines.ts`), and the card keeps its value for the customer to
  spend. Each transaction that gives a cancel's money back asks again under the order's lock, so a card a
  payment issued meanwhile is seen and nothing goes back (`cancelOrder.ts` `refuseLiveCards`,
  `refuseLiveCardLine`). A direct refund of a payment on a sale with a live card stays refused
  (`directRefundProblem`); the sale's other lines give their money back through their own cancel or return.
- **A card line whose card isn't issued yet** (the sale not yet paid in full) can still be cancelled, and its
  money goes back like any line's.
- **Nothing takes a sale line's value back off its card** (`takeBackFromCard` is gone). The sales journal and the
  daily reconciliation still read any negative `REFUND` row tied to a line that was written before
  (`SALE_LINE_CARD_ROW`).

Enforced by: `giftCardSaleBooks.integration.test.ts` ("a live card is never refunded": each refusal, with the
card's balance, its rows and the money checked unmoved) and `giftCardSale.integration.test.ts`.

## 58. A product's retail has one writer and a ledger; a lock stops what's automatic, and markup and rounding are the store's (2026-11-14)

**Decided:** GAP-06 part A, from the owner's standing rules rather than a new ruling: every value change is
transactional with a ledger row ("everything must be transactional, be on a ledger", 2026-11-11, see 57); policy is
the store's configuration with the strictest default (2026-10-30); a store sets up its own lists, never a closed
hardcoded set (2026-10-29); a tag's price is what the register charges (43).

- **One writer for an existing product's retail and was price,** `lib/pricing/retailWriter.ts`. Hand edits, the mass
  price change, the vendor style edit and every importer go through it, and a tripwire
  (`__tests__/retailWriters.test.ts` + `__tests__/fixtures/retail-writers.txt`) fails on a file that writes
  `baseRetail` without being listed, and on a listed file that no longer does.
- **Every change is a `ProductPriceChange` row** in the same transaction, from what to what, through what, by whom.
  The table is append-only (a trigger refuses UPDATE and DELETE). There is no undo: a reversal is another change.
- **A price lock stops anything automatic,** imports, mass changes and style edits, and not a person editing that one
  product on purpose; the screen says it's locked. An import's blank or zero retail cell keeps an existing product's
  price.
- **Changing retail or the lock needs "Change pricing"** (`catalog.pricing`), checked only when the value moves, on
  `PATCH /api/products/[id]` and the mass change, and on the imports gated on "Edit catalog" or "Write purchase
  orders" (`import-basic.ts`, both consignment imports), which keep an existing product's price and count it when the
  importer lacks it. The was price stays on "Edit catalog" for the tag workflow (43). Open: the imports gated on
  "Destructive data operations" (`admin.data`: the generic product import, the legacy POS feed and item export) change
  an existing product's retail without checking `catalog.pricing` (`docs/domains/pricing-catalog.md` "Left open").
- **An importer decides from the row it locks,** `FOR UPDATE` in the transaction that writes it, never from a read
  taken before: a lock or a mass change made while an import runs is kept, not overwritten.
- **Cost × markup in a mass change needs "View cost" too.** Its prices are cost times a markup the caller can see, so
  the preview would give back the cost the list strips (SEC-14). The rest of the mass change stays on "Change
  pricing".
- **Markup is a multiplier from vendor, category or store,** and whether the vendor's or the category's wins is a
  store setting. The default, vendor first, keeps every price a vendor markup gives today.
- **Rounding is a store setting naming a compiled rule** (rule 62): to the cent (the default, invents nothing), up or
  to the nearest whole dollar, or just under the nearest whole dollar (.99 / .95: 100.00 becomes 99.99, the owner's
  rule of 2026-11-14). It applies to prices Holt works out, never to a price typed.
- **A mass change previews, then applies in one transaction,** refusing rows whose price moved since the preview, and
  takes at most 2,000 products, refusing more rather than doing part. It never writes a computed retail that rounds
  to 0 (no price at the register), nor a was price at or under the new retail (a sale tag refuses it): the preview
  skips those rows with the reason.

Rejected:

- **A lock that also stops a person's hand edit.** The lock is there so a file or a bulk run can't undo a deliberate
  price; stopping the deliberate edit would need an unlock first for no gain.
- **Undo for a mass change.** Prices are ledgered, and a void would erase what the register charged in between.
- **Rounding .99 / .95 up to the next such price** (100.00 to 100.99). Owner, 2026-11-14: "generally you only do that
  if it moves the left digit down so 100 should be 99.99 not 100.99".
- **Re-pricing on the screen and sending prices to apply unchecked.** The server works out the preview and refuses
  stale rows, so a price changed by someone else in between is never silently overwritten.

→ `docs/domains/pricing-catalog.md` "Retail is changed in one place"

## 59. Holt runs as several identical app processes on one database, and anything they must agree on lives in that database (2026-11-14)

**Decided:** The owner, 2026-11-14, said two things, and both stand. First, assume one deployment per business
for now, in one place rather than spread across regions. Second, Holt should support regional deployment too,
because "we don't half ass this". Regional means one deployment spread across cloud regions: one primary
database with a standby in a second region, and app servers near each region's stores. It does not mean separate
installs that federate. That work is wanted and planned, not ruled out; it is tracked as `ROADMAP.md` "Scale and
deploy", S-7, and builds on the multi-server tier (S-2 to S-4). The goal is one business of up to 15-50 stores
and 250-1,000 staff on one deployment it owns (docs/HOSTING.md). Step one is that Holt runs correctly as 2-4
identical app processes behind nginx on one host (`APP_REPLICAS`), sharing one Postgres and one uploads volume.

- **What processes must agree on is in Postgres, not memory.** Rate-limit counts (`RateLimitWindow`), a
  generation per in-process cache (`CacheGeneration`, bumped in the writing transaction), send claims on the
  email and text queues, and the locks already there. A process keeps only caches it can prove current: it
  re-reads the generations at most every `CACHE_GENERATION_CHECK_MS` (2s), so a revoked permission stops
  working everywhere within 2s. A restore or practice start-over bumps every generation.
- **Migrations run once, in a one-shot `migrate` service**, before any app process starts; the processes run
  with `RUN_MIGRATIONS=false`. Every `up` path (fresh install, deploy.sh, restore-db.sh) goes through it.
- **The settings screen's version is the `"settings"` cache generation**, not `AppSettings.updated`. A save from
  a page loaded before another save is refused with 409.
- **The app publishes no host port.** The host's own jobs reach it through `nginx-host`, a second small nginx
  on `127.0.0.1:8080` with no TLS (nginx/nginx-host.conf). A separate nginx because nginx will not start at
  all when a certificate it names is missing; as one server block in nginx.conf, a missing certificate took
  cron, the deploy's health gate and restore down with the site.

Rejected:

- **nginx rate limits instead of database ones.** One more place for policy to live, invisible to the app, and
  gone the day there is a second nginx.
- **Shorter TTLs instead of a shared generation.** Still wrong for the length of the TTL, and the caches with
  no TTL (the import's ids) would still be wrong until restart.
- **Postgres LISTEN/NOTIFY.** A dropped connection loses a notification silently; a counter read every 2s
  cannot be missed.
- **`AppSettings.updated` as the settings version.** The automations tick writes that row every few minutes,
  so a page left open would be refused on every save.
- **Migrating in every app process's entrypoint.** They race for Prisma's migration lock; a long migration
  times the losers out.
- **Several app servers (250-1,000 staff) now.** Uploads are on one server's disk, no connection pooler is
  tested and there is no job queue. Planned; docs/HOSTING.md says what is missing.
- **Regional deployment now.** It needs the multi-server tier first. Wanted and planned (ROADMAP S-7), not
  rejected.
- **The 8080 server as a block in nginx.conf.** One certificate problem stopped the host's own jobs as well
  as the site.

→ `docs/HOSTING.md`, `app/src/lib/cacheGeneration.ts`, `app/src/lib/rateLimit.ts`

## 60. A sale price is scheduled on the store's days, decided at read time, and never touches the regular price (2026-11-14)

**Decided:** GAP-06 part B, from the owner's standing rules rather than a new ruling: a tag's price is what the
register charges (43), and typing a sale price at print time was rejected there in favour of scheduled sale prices;
every value change is ledgered and transactional (57, 58); policy is the store's, with the strictest default
(2026-10-30); automations are the store's settings, never a fixed job (2026-11-06).

- **A sale is a name, a run of the store's days (first and last both included) and a sale price per product**
  (`Sale`, `SaleItem`). Whether a price applies is decided when it is read, on the store's day
  (`AppSettings.timezone`), never the browser's. Nothing is written when a sale starts or ends, and
  `Product.baseRetail` stays the regular price: the retail writer and its ledger (58) don't move for a sale.
- **One resolver,** `lib/pricing/salePrice.ts`, read by the product search and scan lookup, the discount policy's list
  price (`catalogLinePolicies` since 61; `catalogListUnits` when this was decided), duplicate, a house call's service line and the tags (rule 42). A sale price applies only while it is below the
  regular price, so a customer never pays more on sale than off it.
- **The sale price is the list price.** A sale line needs no manager PIN at the default limit of 0, a further discount
  is measured from the sale price, and `OrderLineItem.listPrice` records it.
- **One sale price per product per day,** enforced in the writing transaction under a `FOR UPDATE` lock on the
  products, since no unique key can say "ranges don't overlap" and none may be built over a nullable column (rule 64).
- **What may change follows where the sale stands:** before it starts, everything, and it can be deleted; once on,
  only its name and note, and it can be ended early; ended, only name and note. A started sale's rows are the record
  of what was charged, so it is ended, never deleted or edited (the cancel-not-delete rule, 2026-11-06). A sale
  starts today or later.
- **During a sale a SALE tag prints the sale price with the regular price as "was", and a PRODUCT tag prints the sale
  price,** both what the register charges (43). The screen lists the tags that change today and prints them in bulk
  through the batch route with a `kind`. Reports' retail value of stock stays on the regular price.
- **Every change is audited** (`SALE_SCHEDULED`, `SALE_CHANGED`, `SALE_ENDED`, `SALE_DELETED`, group "prices") in its
  transaction.

Rejected:

- **Writing the sale price into `baseRetail` when a sale starts and back when it ends.** It needs a job that must run
  at the store's midnight, and a missed or doubled run leaves the wrong price at the register and in the ledger. A
  read-time decision can't be late.
- **A sale price typed at print time** (rejected in 43): the tag and the register would disagree.
- **Re-pricing open quotes and orders when a sale starts or ends.** Lines keep the price they were added at; changing
  a customer's agreed price is a separate decision (left open).
- **A fixed morning job that prints or emails the tags to change.** If wanted, it is an automation the store turns on
  and sets up in Holt.

Left open: per-store sales, customer-group discounts (part C, decided in 61), sale prices on configured and custom lines.

→ `docs/domains/pricing-catalog.md` "Scheduled sale prices"
## 61. A trade tier is a manager-set entitlement off retail, judged by the server and recorded on the line (2026-11-14)

**Decided:** GAP-06 part C, from the owner's standing rules rather than a new ruling: policy is the store's
configuration with the strictest default, and who gets a discount is a manager's call (2026-10-30); money paths are
transactional and recorded (2026-11-11, see 57 and 58).

- **The tier decides, on retail.** A customer whose tier is active is entitled, on each eligible line, to the line's
  retail less the tier's percent, rounded to the cent (`lib/pricing/tradeTier.ts`, the one home for the arithmetic,
  used by the register, New Quote and the server). Never by the store's retail rounding: it is a discount, not a new
  retail. `isTradeAccount` alone grants nothing, and a tier turned off grants nothing.
- **Eligible lines are catalog products the vendor allows.** `Vendor.allowTradeDiscount` (default on; the vendor
  screen's "Trade discounts apply", audited `VENDOR_TRADE_DISCOUNT_CHANGED`). Configured and custom lines (priced by
  hand), protection plans, gift cards, delivery fees and returns take no tier.
- **A sale item isn't discounted again, unless the store says so.** `AppSettings.pricing.tradeDiscountOnSaleItems`,
  off by default: a trade customer pays the sale price (60) with no tier, needs no PIN for it, and the line records
  the sale price as `listPrice` and no tier; the tier off the sale price is a cashier's discount. On, the tier comes
  off the sale price, needs no PIN and is recorded. Whether an item is on sale is the scheduled-sale resolver's
  answer on the store's day, read in the same function that decides the line's list and baseline
  (`catalogLinePolicies`, rule 42), and handed to the screens by the product lookups beside the setting
  (`lib/pricing/screenPricing.ts`), so the price a screen sends is the one the server accepts.
  A line records whether its list was a sale price (`OrderLineItem.listOnSale`, written with `listPrice` by
  `recordedList`), and a price edit or a quote changing hands asks the tier about the list with that recorded flag,
  never with whether the item is on sale today. So the rule holds after a sale ends: a line listed at a sale price
  still takes the tier only when the store says so, and one listed at the regular price takes it during a sale.
- **A house call takes the customer's tier.** Its service line is a catalog product sold to that customer, so the same
  rules apply: the tier when the vendor allows it, a sale price only when the store says so.
- **It is an entitlement, not a cashier's discount.** The discount policy measures from the entitled price, so a trade
  sale needs no manager's PIN and anything further is a discount like any other, on every writer that runs the policy
  (create-from-cart, add-line, replace-line, price edit, duplicate, a house call's service line; rule 42). `listPrice` stays the retail, so the
  receipt shows the whole saving.
- **The line records it.** `OrderLineItem.tradeTierId` and `tradeDiscountPercent` (CHECK above 0 and at most 100), set
  only on a line sold at or below its entitled price, so a report or a later edit knows why the price is below list.
  The percent is rounded to the hundredth before it prices anything, so the price and the record agree. A price
  edit measures from what the line recorded or the customer's tier now, whichever is lower.
- **The server judges, the screen prices.** The screens price untyped eligible lines when the customer is picked or
  changed, and restore retail when the customer is removed; a typed price is never moved. The server doesn't rewrite
  a price it is sent: a line sent at retail is charged retail.
- **A quote changing hands is re-priced** for the new customer's tier, beside its tax re-rate and under the same rule
  (no payment, a pending one included), and only on lines still at the price they were written at. A kept line whose
  new customer's price is higher is judged again from that price (a manager's PIN past the store's limit), and
  every line records the new customer's tier or none.
- **Making or changing a tier moves money**, so a new tier, a new percent or turning one on also needs Apply
  discounts beside `catalog.pricing`, and each is audited (`TRADE_TIER_CHANGED`).
- **Giving a tier is one writer, refused for a tier turned off, and audited** (`TRADE_TIER_ASSIGNED`) in the save's
  transaction. The route has its own key, Set trade accounts and tax exemptions (`customer.trade`, 2026-11), since no
  other permission covers both what it sets, a standing discount and a tax exemption; Managers hold it by default.
- **A made-to-order product takes no tier.** Its retail is the hand price a configured or custom line was first
  sold at, and a copy of the order is priced at that price (36), so a tier would discount the same piece twice.
  This is about price provenance, not stock: a made-to-order item is still stock like any other (the owner's "an
  item is an item"). Open: such a piece later sold off the floor to a trade customer doesn't get the tier on its
  own; the salesperson types the price, and the manager's limit applies.

Rejected:

- **The tier as an ordinary line discount needing a PIN.** A manager already decided it when they gave the tier;
  asking again at every sale would make the register's default policy (every discount needs a manager) unusable for
  trade customers.
- **`listPrice` as the trade price.** The receipt would hide the trade saving, and a further discount couldn't be
  told from the tier.
- **The server setting the trade price itself.** Every line's unit price comes from the screen and the server judges
  it against the policy (`create-from-cart`, `lib/pos/cartPricing.ts`); a tier is one more baseline for that judgment,
  not a second way prices are set.
- **`Customer.customerGroup` as the price group.** It is a computed spend bucket that changes when levels are
  recalculated; a price must not move because of a report job.

→ `docs/domains/pricing-catalog.md` "Trade tier pricing"

## 62. Scripts run by per-request nonce; styles stay inline-allowed; the proxy only mints the nonce (2026-11-21)

**Decided:** SEC-06. The policy every page sent since the first commit had `'unsafe-inline' 'unsafe-eval'` in
`script-src`, so an injected inline script or event handler still ran. Now:

- **Every page gets a fresh nonce.** `app/src/proxy.ts` mints one per request and sends the policy built by
  `lib/contentSecurityPolicy.ts` on the response and on the request. Next reads the nonce back from the request's
  policy and stamps its own scripts: the App Router by itself, the Pages Router sign-in screens only through the
  `nonce` that `pages/_document.tsx` passes to `<Head>` and `<NextScript>`. `'strict-dynamic'` admits the chunks
  the nonced runtime loads. Production has no `unsafe` keyword for scripts; `next dev` adds `'unsafe-eval'`,
  which React needs there.
- **Styles keep `'unsafe-inline'`, and `style-src` takes no nonce.** The screens use inline `style` props, the
  theme and print `<style>` blocks, and react-toastify injects a `<style>`; a browser that sees a nonce in
  `style-src` ignores `'unsafe-inline'`.
- **The proxy does nothing else.** No authentication: that stays in `requirePage` and the route guards. Its
  matcher skips `/api/`, which gets a static policy from `next.config.js`, also with no `unsafe` keyword for
  scripts. The two sets do not overlap, so no response carries two policies.
- **Embeds the sanitizer keeps are allowed to load.** `frame-src` names the providers in `lib/cms/embedHosts.ts`,
  the list `lib/cms/sanitize.ts` keeps iframes from. The old policy blocked them all through `default-src`.

Rejected:

- **A style nonce, as in Next's guide.** It turns `'unsafe-inline'` off and unstyles the app.
- **Subresource Integrity instead of nonces.** Experimental in Next, and App Router only, so the sign-in screens
  would have no cover.
- **Running the proxy on `/api`.** Next buffers in memory the body of every request a proxy handles and keeps only
  the first 10MB (`proxyClientMaxBodySize`); nginx admits 300MB uploads.
- **Shipping it as `Content-Security-Policy-Report-Only` first.** Chromium reports a Report-Only violation as a
  console info message, not an error (the design's Chromium probe, 2026-11-21), so the page sweep, which fails on
  console errors, would not see one.

**Cost accepted:**

- The static `500.html` Next builds ahead of time (served when a sign-in screen's `getServerSideProps` throws)
  has no nonce, so its scripts are blocked: its text still shows, and its console shows errors.
- Partial prerendering and cache components cannot be turned on without revisiting this: a page built ahead of
  time cannot carry a per-request nonce.
- A third-party script added later must carry the nonce (`next/script` with
  `nonce={(await headers()).get("x-nonce")}`); under `'strict-dynamic'` a host allowlist is ignored.
- Zod's JIT probe (`new Function("")`, zod 4 `core/util.js` `allowsEval`) now throws in the browser when a
  `z.object()` is built and zod falls back, harmlessly. It raises a `securitypolicyviolation` event and no console
  error, so before adding a report endpoint or a violation listener, set `z.config({ jitless: true })` before any
  schema module loads, or it will report noise.

**Enforced by:** `__tests__/contentSecurityPolicy.test.ts` (no unsafe keyword for scripts in production, a nonce
Next reads back, no nonce in `style-src`, every embed provider in `frame-src`), and the browser page sweep
(`e2e/pages.spec.ts`): every page must answer with exactly one nonce policy, the sign-in screens are opened signed
out, and `/api/health` must carry the static policy with no nonce. A script the policy blocks is a console error,
which fails the sweep.

→ `docs/PRODUCTION.md` §2, `docs/domains/cms.md`, `app/src/proxy.ts`

## 63. An order is owed on its customer's account from the moment it is an order, and reaches the books at delivery (2026-11-13)

**Decided (owner, 2026-11-13):** "an ordered is owed when we submit it, but we do not pay tax until it is delivered
... we do show it as a sale on a sales report but it is not in the books until delivered, until then it is a
liability on the ledger." Built 2026-11-30.

- **The customer's account** (`CustomerLedgerEntry`, `Customer.openArBalance`) takes the order when a quote becomes
  an order: a `SALE` for what its counted lines come to, tax included. A quote owes nothing.
- **It follows the order after that:** a line added, changed or cancelled, a delivery fee, the order cancelled or
  put back to a quote. An order that changes hands takes its sale, and the entries of the payments made on it, to
  the customer it now has.
- **One function posts it,** `syncOrderLedger`, and it posts the difference between what the order comes to and
  what the ledger already holds for it, never "this change". A path that runs twice posts once, and an order that
  got here some other way is put right the next time it changes.
- **The books are untouched by any of it.** Revenue and sales tax are recognised at delivery, and money taken
  before then is a liability (`docs/domains/revenue-recognition.md`). So before delivery the customers' accounts
  are ahead of the AR control account by what is owed on orders not yet delivered. That gap is this decision, not
  a fault: a reconciliation between the two has to allow for it, never close it by moving one side.

Rejected: posting the sale to the customer's account at delivery, along with the books, which is what the AR design
first said ("you owe nothing until invoiced"). A customer with a deposit on an order not yet delivered read as in
credit, and one who had paid nothing read as owing nothing, on an order the store was already holding stock and
raising purchase orders for. Also rejected: each route posting its own change. A route that forgot, or ran twice,
left the account wrong with nothing saying so until the daily balance check.

**Enforced by:** `__tests__/orderLedgerCallers.test.ts` (every file that writes an order or a line either calls
the function or says why it has no need to) and `__tests__/integration/orderLedger.integration.test.ts` (each path,
ending at the daily balance check).

→ `docs/domains/sales-orders.md` ("An order on its customer's account"), `docs/domains/accounts-receivable.md`

## 64. The purchase journal is the receiving logs, each matched to its vendor invoice; a return to the vendor is a negative PO and RL (2026-12-11)

**Decided (owner, 2026-12-11):** "Purchase journal would be our receiving logs ... and we should be able to return
to vendor / a negative po and rl", and "We should be able to match the rl to a vendor invoice so we should be able
to enter that, and then a simple journal like this I guess where is the vendor, date, the invoice or ref #,
the rl #, the account group and the cogs", with a vendor-bill import from their books as the layout. Built
2026-12-11.

- **A receiving log (RL) is one delivery,** whatever one receive takes in. Staff enter the vendor's invoice on it:
  the number or a reference, its date, its freight.
- **The journal is one line per RL per account:** each account group's goods to its inventory account, the
  invoice's freight to the freight account, the total to accounts payable. The file for the books leaves the
  payable out: the store's accounting system holds what is owed, so the export is a vendor-bill import.
- **Invoice freight is booked on its own line and never lands on the goods' cost.** Landed cost (26) puts a PO's
  charges into the product's cost, and a sale's cost of goods is taken at that cost, so freight already landed is
  in the goods' line. Freight also landed and booked to the freight account would be counted twice, once at
  purchase and again at each sale. A charge on the PO is how freight lands; freight entered with the invoice is
  expensed, as the owner's books did.
- **A journal is a draft until it is posted,** and while it is one it follows the delivery: a corrected invoice, a
  receipt taken back, a landed charge. Posted, the delivery is locked, and a change to it is refused, as a posted
  sales journal is never regenerated. Only posted journals go in the file.
- **A return to the vendor is a negative PO and a negative RL,** written together as the goods leave. The vendor's
  credit memo is entered on its RL like an invoice, and its journal books everything the other way.

Rejected: crediting a "goods received, not invoiced" account at receipt and clearing it from the bill. It is the
textbook shape, but the store books purchases from the goods received and the invoice for them, in one step.
Also rejected: storing a return's quantities as negative numbers. The stock journal refuses them (its quantities
are positive, with a direction), so the RL records which way the goods went (rule 60) and the screens and the
journal show the sign.

**Enforced by:** `__tests__/integration/purchaseJournal.integration.test.ts` (the lines, the lock, the refusals,
a return, the file) and `__tests__/lib/purchasing/purchaseJournalShared.test.ts` (the arithmetic and the layout).

→ `docs/domains/purchasing.md` ("The purchase journal", "Returns to the vendor"), `docs/domains/accounting.md`

## 65. Holt is AGPL only: no commercial licence, no paid edition, no CLA (2026-11-25)

**Decided (owner, 2026-11-25):** "I have no plans to commercially license at this time, and don't think I ever
would, to monetize it, it would be support, implementation, consulting those things."

- **One licence for all of it.** Every module is in this repository under AGPL-3.0-or-later. Nothing is held back
  for a plan or a paid edition; a deployment switches modules on and off in Settings.
- **Contributions come in under the same licence,** with no contributor licence agreement and no relicensing
  grant (CONTRIBUTING.md).

Rejected: dual licensing, which the NOTICE offered until this entry, and a Premium tier gated by plan, which the
README described though no code ever gated a module by plan. Either one needs a CLA, so outside contributions
could be relicensed, and the owner earns from support, not licences.

**Enforced by:** nothing mechanical; NOTICE, README and CONTRIBUTING.md state it.

## Adding an entry

When a decision is argued and settled — especially when an alternative was
rejected for a reason that will not be obvious later — add it here, and put the
enforcement where it belongs. An entry earns its place if a competent person
could plausibly undo the decision by accident.
