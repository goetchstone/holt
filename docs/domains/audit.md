# Audit trail

Who did what across the store, on one screen. It's GAP-29; the reasoning is DECISIONS 50.

Source read for this runbook: `lib/audit.ts`, `lib/auditCatalog.ts`, `lib/auditFeed.ts`,
`app/(dashboard)/app/admin/audit/*`, `__tests__/auditCoverage.test.ts` (2026-11-06).

## What a store sees

**Admin › Audit Trail** (`admin.audit`, which only the owner and administrators start with). Newest
first, filtered by who, what kind of thing, and dates in the store's time. Nothing on it can be edited.

## Where each fact lives

`lib/auditFeed.ts` reads every history below and merges them. No fact is copied into a second place
(rule 6).

| What | Where it's recorded |
|---|---|
| Order changes, discount approvals, refunds, voided payments | `OrderChangeLog` |
| Gift card movements | `GiftCardTransaction` |
| Store credit | `CustomerCreditTransaction` |
| Commission payout edits | `CommissionPayoutEdit` |
| Stock moved by a person | `StockMovement` |
| Configuration presets | `ConfigChangeLog` |
| Everything else in `lib/auditCatalog.ts` | `AuditEntry` |

**`AuditEntry` holds no foreign keys**, so an entry outlives what it describes. Deleting a quote removes
its own history with it, and its entry is what's left.

## Recording something new

1. If it has a history of its own, write it there, and add the source to `lib/auditFeed.ts` if it's new.
2. Otherwise add the event to `lib/auditCatalog.ts` and call `auditLog(event, actor, facts)`.
3. **Inside a transaction, pass it.** The entry then stands or falls with the action, so the action can't
   happen unrecorded. Outside one, the action has already happened, so a failed write is logged and
   doesn't fail it.

`__tests__/auditCoverage.test.ts` is the tripwire (rule 65). It fails on:

- an event nothing records
- a route of a sensitive shape that records nothing, unless it says why not
- a stated reason that's gone stale

The shapes are bulk deletes and clears, merges, price imports, roles, staff, tax, payment types, database
operations, exports, settings, integration keys, impersonation, automations, email wording and commission
plans.

**Sign-in accounts (2026-11-21).** `SIGN_IN_LINKED` and `SIGN_IN_LINK_REFUSED` are recorded by
`lib/auth/signInAccounts.ts`: the first from NextAuth's `linkAccount` event whenever a Google, Okta or Azure
account is joined to a User, the second when the adapter refuses to join one to a User a staff member already
signs in as (staff-auth.md, "OAuth sign-in is always a fresh sign-in"). Neither is a route, so neither is in
the sensitive shapes; the catalog check covers them.

**A customer's wealth data.** `CUSTOMER_WEALTH_REMOVED` and `CUSTOMER_WEALTH_ALLOWED` are recorded by
`lib/customers/wealthOptOut.ts`, in the transaction that removes the data or allows it again
(customer-intelligence.md, "Removing a customer's wealth data"). The entry names the customer and holds no
wealth figures.

## What it never holds

Passwords, PINs, integration key values or a gift card's barcode, since a barcode spends the card. Settings
are recorded by field name, not value, and integration keys by provider and field.

## Not done

- **Before and after for settings.** Field names say what changed, not to what. Prices and access changes
  do say.
- **What the system does by itself**, like a webhook marking a payment failed or an order's stock being
  committed. This trail is about people.
- **A database restore replaces the trail** with the one in the backup, then records the restore itself.
  The log line for its start is in the application log.
- **Keeping it forever is the only option.** There's no retention setting.
