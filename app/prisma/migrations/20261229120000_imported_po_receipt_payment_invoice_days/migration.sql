-- A POS gives a purchase order's, a receipt's, a payment's and an invoice's day, never its time,
-- and the imports stored the day at 00:00 UTC: the evening before in a store west of UTC, so a
-- store-time report put each on the previous day. The imports now store the instant the day began
-- in the store's time zone (posDay, lib/adapters/legacyPos/shared.ts); this moves the rows already
-- stored. A PO's expected dates hold only a day and stay at 00:00 UTC.
--
-- Rule 13: each value comes from the day the row holds. In these columns a row made in Holt holds
-- the moment it happened, never exactly midnight UTC, so a value on midnight UTC is a day. A moved
-- row is no longer on midnight UTC, so re-running this changes nothing. The zone resolves as
-- getBusinessTimeZone does, falling back to America/New_York when the setting names no zone.
WITH zone AS (
  SELECT COALESCE(
    (SELECT z.name FROM pg_timezone_names z
      WHERE lower(z.name) = lower(btrim((SELECT s."timezone" FROM "AppSettings" s WHERE s."organizationId" = 1)))
      LIMIT 1),
    'America/New_York'
  ) AS name
)
UPDATE "PurchaseOrder" t
SET "orderDate" = (t."orderDate" AT TIME ZONE zone.name) AT TIME ZONE 'UTC'
FROM zone
WHERE t."orderDate" = date_trunc('day', t."orderDate");

WITH zone AS (
  SELECT COALESCE(
    (SELECT z.name FROM pg_timezone_names z
      WHERE lower(z.name) = lower(btrim((SELECT s."timezone" FROM "AppSettings" s WHERE s."organizationId" = 1)))
      LIMIT 1),
    'America/New_York'
  ) AS name
)
UPDATE "ReceivingRecord" t
SET "receivedDate" = (t."receivedDate" AT TIME ZONE zone.name) AT TIME ZONE 'UTC'
FROM zone
WHERE t."receivedDate" = date_trunc('day', t."receivedDate");

WITH zone AS (
  SELECT COALESCE(
    (SELECT z.name FROM pg_timezone_names z
      WHERE lower(z.name) = lower(btrim((SELECT s."timezone" FROM "AppSettings" s WHERE s."organizationId" = 1)))
      LIMIT 1),
    'America/New_York'
  ) AS name
)
UPDATE "Payment" t
SET "paymentDate" = (t."paymentDate" AT TIME ZONE zone.name) AT TIME ZONE 'UTC'
FROM zone
WHERE t."paymentDate" = date_trunc('day', t."paymentDate");

WITH zone AS (
  SELECT COALESCE(
    (SELECT z.name FROM pg_timezone_names z
      WHERE lower(z.name) = lower(btrim((SELECT s."timezone" FROM "AppSettings" s WHERE s."organizationId" = 1)))
      LIMIT 1),
    'America/New_York'
  ) AS name
)
UPDATE "Invoice" t
SET "invoiceDate" = (t."invoiceDate" AT TIME ZONE zone.name) AT TIME ZONE 'UTC'
FROM zone
WHERE t."invoiceDate" = date_trunc('day', t."invoiceDate");
