# Scheduling (Service catalog + availability)

Upgrades the Phase-1 flat-hours booking into a config-driven scheduling system
ported from the upstream RMS codebase (Service / StaffAvailability / CalendarBlock) into
Holt's idiom. **Non-breaking**: when no services + windows are configured the
public booking flow falls back to the flat `AppSettings.bookingConfig` hours, so
existing deployments keep working with zero config. Gated by the existing
`booking` feature flag. Those flat hours (how far ahead, slot length, first and
last hour) are Admin › Settings › Online booking, which links here for services,
weekly hours and time off; this screen names that page where it mentions the
fallback (2026-12-01, when Settings became one page per area).

## Data model (migration `20260603220533_add_scheduling`)

- **Service** — a bookable offering: `name`, `slug` (unique per org), `description`,
  `durationMinutes`, `bufferMinutes`, `price?`, `isPublic`, `isActive`, `sortOrder`.
- **AvailabilityWindow** — a weekly recurring window: `dayOfWeek` (0=Sun..6=Sat),
  `startTime`/`endTime` ("HH:MM", org timezone). Optional `serviceId` (null = all
  services) and `staffMemberId` (null = whole business). **MVP UI manages
  org-wide windows**; the per-service / per-staff columns exist for later.
- **CalendarBlock** — one-off time off / closure: `startsAt`, `endsAt`, `reason?`,
  optional `staffMemberId` (null = business-wide closure).
- **Booking** gains optional `serviceId` + `staffMemberId` (keeps `serviceType`
  free-text for the no-catalog flow).

## Engine (`lib/booking/`)

- `slots.ts` — `generateSlots` (flat business hours). **Unchanged**; the fallback.
- `availability.ts` — `computeWindowSlots({ fromDate, windowDays, durationMinutes,
  bufferMinutes, windows, busy })`: for each day in the window, each matching
  weekday window emits starts stepped by `duration + buffer`, dropping past slots
  and any overlapping a busy interval (bookings + blocks). Pure, returns the same
  `Slot[]` as `generateSlots`. Tested in `__tests__/bookingAvailability.test.ts`.
- `scheduling.ts` — shared primitives: `DAY_OF_WEEK_LABELS`, `isValidHHMM`,
  `hhmmToMinutes`, `minutesToHHMM`. Tested.
- Service slugs, and the organizer part of `bookingUid` in `event.ts`, come
  from `slugify` in `lib/slugify.ts`, shared with the CMS editors
  (`__tests__/slugify.test.ts`). It splits on runs of anything but `a-z0-9`
  and joins with `-`; moved out of `scheduling.ts` on 2026-11-20, when CodeQL
  flagged the old trailing-dash trim as polynomial (alert 68).
- `serviceRequestBody.ts` — zod parsers for service / window / block create +
  service update. Tested.
- `requestBody.ts` / `ics.ts` / `icsToken.ts` — the public booking body, the
  `.ics` download and its HMAC capability token. Fuzzed in
  `__tests__/fuzz/booking.fuzz.test.ts` and `capabilityTokens.fuzz.test.ts`, which
  found three bugs. A body with an empty date made the end-after-start refine
  call `.getTime()` on a string, and the resulting TypeError went to the
  visitor as the 400 message. The admin time-off parser in
  `serviceRequestBody.ts` had the same refine, and both now compare only real
  `Date`s. A control character in customer text made
  an invalid `.ics` (TEXT values now drop CTLs other than HTAB). A 32-character
  non-ASCII `?token=` threw inside `timingSafeEqual` (the check now compares byte
  lengths).

## API

The admin routes take "Change settings" (`admin.settings`), the key Admin >
Scheduling and Admin > Bookings open on. `/api/services`, `/api/services/[id]`
and the bookings list were role lists admitting the Owner and Administrators
until 2026-11-21: the same audience by default, but now a role the store grants
Change settings can use them too.

| Route | Method | Auth | Purpose |
|---|---|---|---|
| `/api/services` | GET / POST | `admin.settings` | List / create services (slug from name) |
| `/api/services/[id]` | PATCH / DELETE | `admin.settings` | Edit / remove (bookings keep history via SetNull) |
| `/api/services/public` | GET | public | Public+active services for the /book picker |
| `/api/scheduling/windows` | GET / POST | `admin.settings` | List / add availability windows |
| `/api/scheduling/windows/[id]` | DELETE | `admin.settings` | Remove a window |
| `/api/scheduling/blocks` | GET / POST | `admin.settings` | List / add time off |
| `/api/scheduling/blocks/[id]` | DELETE | `admin.settings` | Remove time off |
| `/api/bookings/availability` | GET | public | `?serviceId` → window slots; else flat. Subtracts bookings + blocks |
| `/api/bookings` | GET | `admin.settings` | The bookings list on Admin > Bookings |
| `/api/bookings` | POST | public | Accepts `serviceId`; derives end from the service duration + uses its name as the label |
| `/api/bookings/feed.ics` | GET | `?token=` | The bookings calendar feed for a calendar app to subscribe to. 404 when `BOOKING_FEED_TOKEN` is unset or the token does not match; the token is compared in constant time (`lib/auth/secretsEqual.ts`, since 2026-11-20) |

## UI

- Admin: `app/(dashboard)/app/admin/scheduling/` — Services, Weekly hours, and
  Time off management (one page). Linked from the Admin hub ("Scheduling" card).
- Public: `app/(site)/book/BookingView.tsx` — when services exist, a service
  picker appears first and availability loads per service; with no services it's
  the original flat slot list.

## Verification checklist

- [ ] `npm run validate` clean; engine + requestBody unit tests pass.
- [ ] No services configured → `/book` shows the flat slot list (unchanged).
- [ ] Add a service + a Mon 9–17 window → `/book` shows that service; picking it
      lists Monday slots stepped by the duration.
- [ ] A time-off block removes overlapping slots.
- [ ] Booking a service stores `serviceId` + derives `endsAt` from its duration.

## Not ported yet (tracked)

Per-staff assignment + per-staff calendars (assigning a booking to a specific
staff member and showing each person's availability) — the schema supports it
(`staffMemberId` on windows/blocks/bookings) but the MVP UI is org-wide. Follow-up.
