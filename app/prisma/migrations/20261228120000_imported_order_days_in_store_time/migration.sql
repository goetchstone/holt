-- The POS gives an order's day, not its time, and the import stored that day at 00:00 UTC: the
-- evening before in a store west of UTC, so every report that buckets by AppSettings.timezone put
-- an imported sale on the previous day. The import now stores the instant the day began in the
-- store's time zone (posDay, lib/adapters/legacyPos/shared.ts); this moves the rows already imported.
--
-- Rule 13: each value comes from the day the row holds. An imported order has no createdBy and
-- sits exactly on midnight UTC; an order made in Holt records who made it and holds its own instant.
-- A moved row is no longer on midnight UTC, so re-running this changes nothing. The zone resolves as
-- getBusinessTimeZone does, falling back to America/New_York when the setting names no zone.
WITH zone AS (
  SELECT COALESCE(
    (SELECT z.name FROM pg_timezone_names z
      WHERE lower(z.name) = lower(btrim((SELECT s."timezone" FROM "AppSettings" s WHERE s."organizationId" = 1)))
      LIMIT 1),
    'America/New_York'
  ) AS name
)
UPDATE "SalesOrder" o
SET
  "orderDate" = CASE
    WHEN o."orderDate" = date_trunc('day', o."orderDate")
      THEN (o."orderDate" AT TIME ZONE zone.name) AT TIME ZONE 'UTC'
    ELSE o."orderDate"
  END,
  "quoteDate" = CASE
    WHEN o."quoteDate" = date_trunc('day', o."quoteDate")
      THEN (o."quoteDate" AT TIME ZONE zone.name) AT TIME ZONE 'UTC'
    ELSE o."quoteDate"
  END
FROM zone
WHERE o."createdBy" IS NULL
  AND (o."orderDate" = date_trunc('day', o."orderDate")
    OR o."quoteDate" = date_trunc('day', o."quoteDate"));
