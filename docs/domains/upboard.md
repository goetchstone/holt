# Up-Board — Staff Rotation

The "who's next to help a walk-in customer" board. One per store location, independent of each other. Designed for high-traffic floor staff who clock in at the front desk and rotate through customer assignments.

This is operationally distinct from time-clock or payroll — those use a separate `StaffShift` lifecycle for compliance, but `StaffShift` IS the model the up-board reads from.

## Models

| Model | Purpose |
|---|---|
| `StaffShift` | One row per (staff, clock-in, clock-out) session. `clockOut: null` = currently on the board. |
| `UpBoardEntry` | Order on a store's board, keyed by `storeLocationId`. Position-indexed. Live state, not history. |
| `StaffMember` | The person; tied to `User` via `userId` when they've logged in |

## Status model

`UpBoardEntry.status` is a `UpBoardStatus` enum (verified against schema 2026-05-20):

| Status | Meaning |
|---|---|
| `UP` | Next in line to take a customer |
| `WITH_CUSTOMER` | Currently helping a customer |
| `ON_BREAK` | Temporarily unavailable |
| `AVAILABLE` | In rotation but not next |

Default on insert is `AVAILABLE`. Exactly one entry per store is `UP`: after every change, compaction keeps the first UP, steps any other UP down to AVAILABLE, and promotes the first AVAILABLE when nobody is UP (`planCompaction`).

## Lifecycle

All logic is in `lib/upboard.ts`; the routes under `pages/api/upboard/` parse and answer. Every change is one transaction under one advisory lock (`UPBOARD_LOCK_SPACE`), so concurrent presses can't leave a gap, two UPs, or a 500 from the unique (store, position) index.

| Event | Effect |
|---|---|
| **Clock in** (`POST /api/upboard/clock-in`, `{ staffMemberId, storeLocationId }`) | Refuses an inactive store or staff member (404) and an open shift (409). Creates the `StaffShift`, puts the person at the bottom of that store's board, compacts. |
| **Clock out** (`POST /api/upboard/clock-out`) | Closes open shifts at now, removes the entry, compacts. |
| **Auto-expire** | See below. |

Compaction (`planCompaction`, pure): positions renumbered 1..N in order, and exactly one UP as above. Rows are updated one by one in position order, because the unique (store, position) index is checked per row.

## Per-store independence

Each `StoreLocation` has its own board. `GET /api/upboard/[store]` takes the store's id and returns just that store's queue. Cross-store visibility doesn't exist — Main Showroom front desk shouldn't see West Showroom's queue.

## 9-hour auto-expire

`expireStaleShifts()` runs on every board read, not on a schedule. A shift open longer than `SHIFT_MAX_HOURS` (9) is closed at 9 hours past its clock-in, not at the read, so a shift found the next day doesn't record a day. Its person leaves every board. A plain count runs first, so a read with nothing stale takes no lock; concurrent readers close a shift once.

## Dashboard widget

`components/dashboard/UpBoard.tsx` — one store's board. The staff home page (`/app`, `app/(dashboard)/app/HomeView.tsx`) renders one per store under "Designer Rotation", side by side, when the Up Board module is on. Each polls `GET /api/upboard/<storeId>` every 15 seconds, and shows a toast when a sign-in, action or sign-out is refused. There is no separate per-store page.

## Action types

`POST /api/upboard/action` with `{ staffMemberId, action, customerNote? }` — verified against source 2026-05-20:

| Action string | Effect |
|---|---|
| `take_customer` | Person currently at status `UP` transitions to `WITH_CUSTOMER` and a walk-in `CustomerInteraction` opens; compaction promotes the next AVAILABLE. |
| `finish_customer` | Person at `WITH_CUSTOMER` returns to the bottom as `AVAILABLE`; their open interaction closes. |
| `go_on_break` | Person moves to `ON_BREAK` (removed from rotation temporarily). |
| `return_from_break` | Person returns to bottom of rotation as `AVAILABLE`. |

The handler explicitly rejects unknown action strings with a 400 listing the four valid values.

`customerNote` is an optional free-text annotation captured alongside the `take_customer` transition for downstream interaction-logging.

## Verification checklist (before touching up-board code)

- [ ] A change goes through `lib/upboard.ts`, inside its transaction and lock
- [ ] Per-store independence preserved: queries key on `storeLocationId`
- [ ] New action strings go in `UP_BOARD_ACTIONS` and this runbook

## Test coverage

- `__tests__/lib/upboardCompaction.test.ts`: the compaction rule and id parsing.
- `__tests__/integration/upboard.integration.test.ts`: the rotation, refusals, two stores apart, six concurrent clock-ins, and the expiry closing a shift once at the limit.
- `__tests__/integration/upboardRoster.integration.test.ts`: the Sign In panel's roster.

## Known gaps

- No mobile-specific view — designers on iPad see the same UI as desktop managers
- No "who served whom" historical report — useful for performance analysis but not built
- No fairness-rule customization — round-robin is hard-coded
- No integration with up-coming Lead Score notifications (a HOT lead walking in could surface a hint about which designer's specialty matches)

---
Last verified: 2026-12-11
