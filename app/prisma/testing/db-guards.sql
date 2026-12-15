-- /app/prisma/testing/db-guards.sql
--
-- Database-level guards, re-applied to the INTEGRATION TEST database.
--
-- Why this file exists: jest.integration.setup.ts builds the test schema with
-- `prisma db push`, not `prisma migrate deploy` -- deliberately, for speed, and
-- documented there. But `db push` only applies schema.prisma. Every trigger,
-- function and raw-SQL CHECK lives in migration SQL, so NONE of them existed in
-- the test database. An entire class of protection was untested and untestable,
-- and that was discovered the only way it could be: an integration test
-- asserted a trigger fires and the delete succeeded instead.
--
-- These statements are copied from the migrations that own them and MUST stay
-- in step. __tests__/dbGuardsCoverage.test.ts fails if a migration grows a
-- guard this file does not carry.
--
-- Every statement must be idempotent -- it runs after each schema push.

-- 20260428_payment_delete_immutability_trigger
-- Payments in terminal states are append-only; refunds are new INSERT rows.
CREATE OR REPLACE FUNCTION enforce_payment_delete_immutability()
RETURNS trigger AS $$
BEGIN
  IF OLD.status IN ('COMPLETED', 'REFUNDED', 'VOIDED') THEN
    RAISE EXCEPTION
      'Cannot DELETE Payment id=% with status=% -- payments in terminal states are append-only. Refunds must be recorded as new INSERT rows with originalPaymentId set. See SOR plan Phase 0 B6 + docs/domains/accounting.md.',
      OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS payment_delete_immutability ON "Payment";
CREATE TRIGGER payment_delete_immutability
BEFORE DELETE ON "Payment"
FOR EACH ROW
EXECUTE FUNCTION enforce_payment_delete_immutability();

-- 20260606_journal_entry_balance_check
--
-- An entry whose debits do not equal its credits is not an entry. Production
-- has rejected them since 2026-06-06; the integration database could still
-- create them, because db push does not apply migration SQL.
--
-- This was excluded when the guards file was written: applying it failed 9
-- dailyReconciliation tests whose fixtures built exactly that impossible shape.
-- Those fixtures are fixed (issue #115), so the constraint is live here now.
ALTER TABLE "JournalEntry"
  DROP CONSTRAINT IF EXISTS "JournalEntry_balanced_check";
ALTER TABLE "JournalEntry"
  ADD CONSTRAINT "JournalEntry_balanced_check"
  CHECK ("totalDebits" = "totalCredits");

-- 20260801120000_add_configurable_imports
-- A RECONCILE definition needs a registered runner; the engine cannot
-- reconcile from mapping alone.
ALTER TABLE "ImportDefinition" DROP CONSTRAINT IF EXISTS "ImportDefinition_reconcile_requires_runner";
ALTER TABLE "ImportDefinition"
  ADD CONSTRAINT "ImportDefinition_reconcile_requires_runner" CHECK (
    "importMode" <> 'RECONCILE' OR "runnerKey" IS NOT NULL
  );

-- 20261016120000_stock_places_and_journal
-- A position always holds something; a row at zero or below is no stock.
ALTER TABLE "InventoryPosition" DROP CONSTRAINT IF EXISTS "InventoryPosition_quantity_positive";
ALTER TABLE "InventoryPosition" ADD CONSTRAINT "InventoryPosition_quantity_positive" CHECK (quantity > 0);

-- The stock journal: positive quantities, at least one side in the books, and
-- each side a whole place or nothing.
ALTER TABLE "StockMovement" DROP CONSTRAINT IF EXISTS "StockMovement_quantity_positive";
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_quantity_positive" CHECK (quantity > 0);
ALTER TABLE "StockMovement" DROP CONSTRAINT IF EXISTS "StockMovement_has_a_side";
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_has_a_side" CHECK (
  "fromStoreLocationId" IS NOT NULL OR "toStoreLocationId" IS NOT NULL
);
ALTER TABLE "StockMovement" DROP CONSTRAINT IF EXISTS "StockMovement_whole_places";
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_whole_places" CHECK (
  ("fromStoreLocationId" IS NULL) = ("fromStockLocationId" IS NULL)
  AND ("toStoreLocationId" IS NULL) = ("toStockLocationId" IS NULL)
  AND ("fromSalesOrderId" IS NULL OR "fromStoreLocationId" IS NOT NULL)
  AND ("toSalesOrderId" IS NULL OR "toStoreLocationId" IS NOT NULL)
);

-- The journal is never rewritten: a correction is a new movement.
CREATE OR REPLACE FUNCTION enforce_stock_movement_append_only()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION
    'StockMovement is append-only (id=%): correct stock with a new movement through lib/inventory/ledger.ts, never by changing history.',
    OLD.id
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS stock_movement_append_only ON "StockMovement";
CREATE TRIGGER stock_movement_append_only
BEFORE UPDATE OR DELETE ON "StockMovement"
FOR EACH ROW
EXECUTE FUNCTION enforce_stock_movement_append_only();

-- 20261017120000_document_stock_flows
-- A transfer never receives less than nothing or more than it shipped.
ALTER TABLE "InventoryTransfer" DROP CONSTRAINT IF EXISTS "InventoryTransfer_received_within_quantity";
ALTER TABLE "InventoryTransfer" ADD CONSTRAINT "InventoryTransfer_received_within_quantity" CHECK (
  "receivedQuantity" >= 0 AND "receivedQuantity" <= quantity
);

-- 20261019120000_returns_money
-- Store credit is never spent past zero.
ALTER TABLE "Customer" DROP CONSTRAINT IF EXISTS "Customer_creditBalance_nonnegative";
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_creditBalance_nonnegative" CHECK ("creditBalance" >= 0);

-- 20261030120000_discount_policy
-- What staff may discount alone is a whole percent, 0 to 100.
ALTER TABLE "AppSettings" DROP CONSTRAINT IF EXISTS "AppSettings_discountLimitPercent_range";
ALTER TABLE "AppSettings" ADD CONSTRAINT "AppSettings_discountLimitPercent_range" CHECK (
  "discountLimitPercent" >= 0 AND "discountLimitPercent" <= 100
);

-- 20261031120000_idle_logoff
-- The idle time is 5 to 720 minutes, or 0 for never.
ALTER TABLE "AppSettings" DROP CONSTRAINT IF EXISTS "AppSettings_idleLogoffMinutes_range";
ALTER TABLE "AppSettings" ADD CONSTRAINT "AppSettings_idleLogoffMinutes_range" CHECK (
  "idleLogoffMinutes" = 0 OR ("idleLogoffMinutes" >= 5 AND "idleLogoffMinutes" <= 720)
);

-- 20261101120000_quote_holds
-- A quote holds stock for 0 to 365 days.
ALTER TABLE "AppSettings" DROP CONSTRAINT IF EXISTS "AppSettings_quoteHoldMaxDays_range";
ALTER TABLE "AppSettings" ADD CONSTRAINT "AppSettings_quoteHoldMaxDays_range" CHECK (
  "quoteHoldMaxDays" >= 0 AND "quoteHoldMaxDays" <= 365
);

-- 20261101140000_customer_referrals
-- Nobody refers themselves.
ALTER TABLE "Customer" DROP CONSTRAINT IF EXISTS "Customer_not_referred_by_self";
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_not_referred_by_self" CHECK (
  "referredByCustomerId" IS NULL OR "referredByCustomerId" <> "id"
);

-- 20261101160000_service_checklists
-- A checklist step is due 0 to 365 days after it is applied, or has no due date;
-- steps count up from 0.
ALTER TABLE "ServiceChecklistStep" DROP CONSTRAINT IF EXISTS "ServiceChecklistStep_dueAfterDays_range";
ALTER TABLE "ServiceChecklistStep" ADD CONSTRAINT "ServiceChecklistStep_dueAfterDays_range" CHECK (
  "dueAfterDays" IS NULL OR ("dueAfterDays" >= 0 AND "dueAfterDays" <= 365)
);
ALTER TABLE "ServiceChecklistStep" DROP CONSTRAINT IF EXISTS "ServiceChecklistStep_position_nonnegative";
ALTER TABLE "ServiceChecklistStep" ADD CONSTRAINT "ServiceChecklistStep_position_nonnegative" CHECK (
  "position" >= 0
);

-- 20261102100000_product_sources
-- Another vendor's cost for an item is never negative, and its item number is
-- never blank.
ALTER TABLE "ProductSource" DROP CONSTRAINT IF EXISTS "ProductSource_cost_nonnegative";
ALTER TABLE "ProductSource" ADD CONSTRAINT "ProductSource_cost_nonnegative" CHECK (
  "cost" IS NULL OR "cost" >= 0
);
ALTER TABLE "ProductSource" DROP CONSTRAINT IF EXISTS "ProductSource_itemNumber_not_blank";
ALTER TABLE "ProductSource" ADD CONSTRAINT "ProductSource_itemNumber_not_blank" CHECK (
  "itemNumber" IS NULL OR btrim("itemNumber") <> ''
);

-- 20261102200000_vendor_aliases
-- A merged vendor's old name is never blank.
ALTER TABLE "VendorAlias" DROP CONSTRAINT IF EXISTS "VendorAlias_name_not_blank";
ALTER TABLE "VendorAlias" ADD CONSTRAINT "VendorAlias_name_not_blank" CHECK (
  btrim("name") <> ''
);

-- 20261103180000_split_share
-- A split's share to the salesperson, and the store's default, are 1 to 99.
ALTER TABLE "SalesOrder" DROP CONSTRAINT IF EXISTS "SalesOrder_splitPercent_range";
ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_splitPercent_range" CHECK (
  "splitPercent" >= 1 AND "splitPercent" <= 99
);
ALTER TABLE "AppSettings" DROP CONSTRAINT IF EXISTS "AppSettings_defaultSplitPercent_range";
ALTER TABLE "AppSettings" ADD CONSTRAINT "AppSettings_defaultSplitPercent_range" CHECK (
  "defaultSplitPercent" >= 1 AND "defaultSplitPercent" <= 99
);

-- 20261103220000_customer_messages
-- A timed customer message goes out at an hour 0-23, 0-90 days from its event;
-- a message is queued or skipped.
ALTER TABLE "CustomerMessageSetting" DROP CONSTRAINT IF EXISTS "CustomerMessageSetting_sendHour_range";
ALTER TABLE "CustomerMessageSetting" ADD CONSTRAINT "CustomerMessageSetting_sendHour_range" CHECK (
  "sendHour" IS NULL OR ("sendHour" >= 0 AND "sendHour" <= 23)
);
ALTER TABLE "CustomerMessageSetting" DROP CONSTRAINT IF EXISTS "CustomerMessageSetting_offsetDays_range";
ALTER TABLE "CustomerMessageSetting" ADD CONSTRAINT "CustomerMessageSetting_offsetDays_range" CHECK (
  "offsetDays" IS NULL OR ("offsetDays" >= 0 AND "offsetDays" <= 90)
);
ALTER TABLE "CustomerMessage" DROP CONSTRAINT IF EXISTS "CustomerMessage_status_known";
ALTER TABLE "CustomerMessage" ADD CONSTRAINT "CustomerMessage_status_known" CHECK (
  "status" IN ('QUEUED', 'SKIPPED')
);

-- A message goes by a known channel; a customer prefers a known one; a text goes
-- to a number in E.164, and an opt-out says how it came.
ALTER TABLE "CustomerMessageSetting" DROP CONSTRAINT IF EXISTS "CustomerMessageSetting_channel_known";
ALTER TABLE "CustomerMessageSetting" ADD CONSTRAINT "CustomerMessageSetting_channel_known" CHECK (
  "channel" IN ('EMAIL', 'TEXT', 'BOTH', 'CUSTOMER')
);
ALTER TABLE "Customer" DROP CONSTRAINT IF EXISTS "Customer_preferredChannel_known";
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_preferredChannel_known" CHECK (
  "preferredChannel" IS NULL OR "preferredChannel" IN ('EMAIL', 'TEXT', 'BOTH')
);
ALTER TABLE "SmsQueue" DROP CONSTRAINT IF EXISTS "SmsQueue_toPhone_e164";
ALTER TABLE "SmsQueue" ADD CONSTRAINT "SmsQueue_toPhone_e164" CHECK (
  "toPhone" ~ '^\+[1-9][0-9]{7,14}$'
);
ALTER TABLE "SmsOptOut" DROP CONSTRAINT IF EXISTS "SmsOptOut_phone_e164";
ALTER TABLE "SmsOptOut" ADD CONSTRAINT "SmsOptOut_phone_e164" CHECK (
  "phone" ~ '^\+[1-9][0-9]{7,14}$'
);
ALTER TABLE "SmsOptOut" DROP CONSTRAINT IF EXISTS "SmsOptOut_source_known";
ALTER TABLE "SmsOptOut" ADD CONSTRAINT "SmsOptOut_source_known" CHECK (
  "source" IN ('REPLY', 'PROVIDER')
);

-- A reorder point's level and least order are above zero; a low-stock alert goes
-- at an hour 0-23.
ALTER TABLE "ReorderPoint" DROP CONSTRAINT IF EXISTS "ReorderPoint_minQuantity_positive";
ALTER TABLE "ReorderPoint" ADD CONSTRAINT "ReorderPoint_minQuantity_positive" CHECK (
  "minQuantity" > 0
);
ALTER TABLE "ReorderPoint" DROP CONSTRAINT IF EXISTS "ReorderPoint_orderQuantity_positive";
ALTER TABLE "ReorderPoint" ADD CONSTRAINT "ReorderPoint_orderQuantity_positive" CHECK (
  "orderQuantity" IS NULL OR "orderQuantity" > 0
);
ALTER TABLE "AppSettings" DROP CONSTRAINT IF EXISTS "AppSettings_lowStockAlertHour_range";
ALTER TABLE "AppSettings" ADD CONSTRAINT "AppSettings_lowStockAlertHour_range" CHECK (
  "lowStockAlertHour" IS NULL OR ("lowStockAlertHour" >= 0 AND "lowStockAlertHour" <= 23)
);

-- How often a place is counted (lib/inventory/countSchedule.ts).
ALTER TABLE "StockLocation" DROP CONSTRAINT IF EXISTS "StockLocation_countEveryDays_range";
ALTER TABLE "StockLocation" ADD CONSTRAINT "StockLocation_countEveryDays_range" CHECK (
  "countEveryDays" IS NULL OR "countEveryDays" BETWEEN 1 AND 3650
);

-- A client's odds of closing are 1 to 10 (lib/clientProfile.ts).
ALTER TABLE "ClientProfile" DROP CONSTRAINT IF EXISTS "ClientProfile_closeLikelihood_range";
ALTER TABLE "ClientProfile" ADD CONSTRAINT "ClientProfile_closeLikelihood_range" CHECK (
  "closeLikelihood" IS NULL OR "closeLikelihood" BETWEEN 1 AND 10
);

-- A tag's was price, photo size, print mode and cost code (lib/labels/).
ALTER TABLE "Product" DROP CONSTRAINT IF EXISTS "Product_wasPrice_positive";
ALTER TABLE "Product" ADD CONSTRAINT "Product_wasPrice_positive" CHECK (
  "wasPrice" IS NULL OR "wasPrice" > 0
);
ALTER TABLE "LabelTemplate" DROP CONSTRAINT IF EXISTS "LabelTemplate_photoDots_range";
ALTER TABLE "LabelTemplate" ADD CONSTRAINT "LabelTemplate_photoDots_range" CHECK (
  "photoDots" IS NULL OR "photoDots" BETWEEN 1 AND 2000
);
ALTER TABLE "StaffMember" DROP CONSTRAINT IF EXISTS "StaffMember_tagPrintMode_known";
ALTER TABLE "StaffMember" ADD CONSTRAINT "StaffMember_tagPrintMode_known" CHECK (
  "tagPrintMode" IS NULL OR "tagPrintMode" IN ('ONE_AT_A_TIME', 'BATCH')
);
ALTER TABLE "AppSettings" DROP CONSTRAINT IF EXISTS "AppSettings_costCipherKey_letters";
ALTER TABLE "AppSettings" ADD CONSTRAINT "AppSettings_costCipherKey_letters" CHECK (
  "costCipherKey" IS NULL OR "costCipherKey" ~ '^[A-Z]{10}$'
);

-- The morning email's hour, and who gets suggested (lib/followUpEmail.ts, lib/clientBook.ts).
ALTER TABLE "AppSettings" DROP CONSTRAINT IF EXISTS "AppSettings_followUpEmailHour_range";
ALTER TABLE "AppSettings" ADD CONSTRAINT "AppSettings_followUpEmailHour_range" CHECK (
  "followUpEmailHour" IS NULL OR "followUpEmailHour" BETWEEN 0 AND 23
);
ALTER TABLE "AppSettings" DROP CONSTRAINT IF EXISTS "AppSettings_outreachMinLifetimeSpend_positive";
ALTER TABLE "AppSettings" ADD CONSTRAINT "AppSettings_outreachMinLifetimeSpend_positive" CHECK (
  "outreachMinLifetimeSpend" IS NULL OR "outreachMinLifetimeSpend" > 0
);
ALTER TABLE "AppSettings" DROP CONSTRAINT IF EXISTS "AppSettings_outreachLapsedMonths_range";
ALTER TABLE "AppSettings" ADD CONSTRAINT "AppSettings_outreachLapsedMonths_range" CHECK (
  "outreachLapsedMonths" IS NULL OR "outreachLapsedMonths" BETWEEN 1 AND 120
);
ALTER TABLE "AppSettings" DROP CONSTRAINT IF EXISTS "AppSettings_outreachQuietDays_range";
ALTER TABLE "AppSettings" ADD CONSTRAINT "AppSettings_outreachQuietDays_range" CHECK (
  "outreachQuietDays" IS NULL OR "outreachQuietDays" BETWEEN 1 AND 3650
);

-- 20261106120000_automation_settings
-- How often an automation runs is one of four, each with what it needs and nothing else.
ALTER TABLE "AutomationSetting" DROP CONSTRAINT IF EXISTS "AutomationSetting_schedule";
ALTER TABLE "AutomationSetting" ADD CONSTRAINT "AutomationSetting_schedule" CHECK (
  ("frequency" = 'EVERY_MINUTES' AND "everyMinutes" >= 5 AND "hour" IS NULL AND "weekday" IS NULL)
  OR ("frequency" = 'HOURLY' AND "everyMinutes" IS NULL AND "hour" IS NULL AND "weekday" IS NULL)
  OR ("frequency" = 'DAILY' AND "everyMinutes" IS NULL AND "hour" BETWEEN 0 AND 23 AND "weekday" IS NULL)
  OR ("frequency" = 'WEEKLY' AND "everyMinutes" IS NULL AND "hour" BETWEEN 0 AND 23 AND "weekday" BETWEEN 0 AND 6)
);
ALTER TABLE "AutomationSetting" DROP CONSTRAINT IF EXISTS "AutomationSetting_lastStatus";
ALTER TABLE "AutomationSetting" ADD CONSTRAINT "AutomationSetting_lastStatus" CHECK (
  "lastStatus" IS NULL OR "lastStatus" IN ('RUNNING', 'OK', 'FAILED', 'SKIPPED')
);

-- 20261106140000_email_look
-- An email's colour goes into a style attribute, so only a plain #rrggbb is let in.
ALTER TABLE "AppSettings" DROP CONSTRAINT IF EXISTS "AppSettings_emailAccentColor_hex";
ALTER TABLE "AppSettings" ADD CONSTRAINT "AppSettings_emailAccentColor_hex" CHECK (
  "emailAccentColor" IS NULL OR "emailAccentColor" ~ '^#[0-9a-fA-F]{6}$'
);

-- 20261114120000_price_tools
-- A category's markup is a multiplier above zero; NULL follows the vendor's or the store's.
ALTER TABLE "Category" DROP CONSTRAINT IF EXISTS "Category_defaultMarkup_positive";
ALTER TABLE "Category" ADD CONSTRAINT "Category_defaultMarkup_positive" CHECK (
  "defaultMarkup" IS NULL OR "defaultMarkup" > 0
);
-- The price ledger is never rewritten: a correction is another change.
CREATE OR REPLACE FUNCTION enforce_product_price_change_append_only()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION
    'ProductPriceChange is append-only (id=%): change a price again through lib/pricing/retailWriter.ts, never by changing history.',
    OLD.id
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS product_price_change_append_only ON "ProductPriceChange";
CREATE TRIGGER product_price_change_append_only
BEFORE UPDATE OR DELETE ON "ProductPriceChange"
FOR EACH ROW
EXECUTE FUNCTION enforce_product_price_change_append_only();

-- 20261114190000_scheduled_sales
-- A sale's last day is on or after its first; ended early is who and when, or neither;
-- a sale price is above zero.
ALTER TABLE "Sale" DROP CONSTRAINT IF EXISTS "Sale_dates_ordered";
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_dates_ordered" CHECK ("endsOn" >= "startsOn");
ALTER TABLE "Sale" DROP CONSTRAINT IF EXISTS "Sale_endedEarly_complete";
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_endedEarly_complete" CHECK (
  ("endedEarlyAt" IS NULL) = ("endedEarlyBy" IS NULL)
);
ALTER TABLE "SaleItem" DROP CONSTRAINT IF EXISTS "SaleItem_salePrice_positive";
ALTER TABLE "SaleItem" ADD CONSTRAINT "SaleItem_salePrice_positive" CHECK ("salePrice" > 0);
-- 20261114200000_trade_tier_pricing
-- A recorded trade percent takes something off and no more than everything.
ALTER TABLE "OrderLineItem" DROP CONSTRAINT IF EXISTS "OrderLineItem_tradeDiscountPercent_range";
ALTER TABLE "OrderLineItem" ADD CONSTRAINT "OrderLineItem_tradeDiscountPercent_range" CHECK (
  "tradeDiscountPercent" IS NULL OR ("tradeDiscountPercent" > 0 AND "tradeDiscountPercent" <= 100)
);

-- 20261211120000_receiving_logs_and_purchase_journal
-- Freight is what the invoice charged; a return's journal turns it around.
ALTER TABLE "ReceivingLog" DROP CONSTRAINT IF EXISTS "ReceivingLog_freight_not_negative";
ALTER TABLE "ReceivingLog" ADD CONSTRAINT "ReceivingLog_freight_not_negative" CHECK ("freight" >= 0);

-- 20261212120000_till_variance_limits
-- The register blocks over a bigger difference than the one that needs a note.
ALTER TABLE "AppSettings" DROP CONSTRAINT IF EXISTS "AppSettings_tillVariance_limits";
ALTER TABLE "AppSettings" ADD CONSTRAINT "AppSettings_tillVariance_limits" CHECK (
  "tillVarianceNoteOver" >= 0 AND "tillVarianceBlockOver" > "tillVarianceNoteOver"
);
