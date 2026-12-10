// /app/src/lib/imports/data/legacyPosPaymentMode.ts
//
// DATA, not code -- the proof for imports-configurable.md's motivating
// case. The POS's resolvePaymentMode() (lib/adapters/legacyPos/
// shared.ts) decodes numeric payment-mode codes into display strings
// ("Card Connect", "Credit Note", ...) that land verbatim in
// Payment.paymentType, a free-text column outside holt's bounded
// PaymentMethod enum (CASH/CARD/CHECK/GIFT_CARD/STORE_CREDIT/WIRE/ACH/
// FINANCE/OTHER). journalEntry.ts's paymentGlMap lookup then skips every
// row whose paymentType it doesn't recognise (the "Unmapped payment type"
// warning in lib/journalEntry.ts).
//
// This module is the value-mapping SHAPE that closes that gap -- exactly
// what would live in the ImportValueMapping table for a real "POS
// Payment Mode" ImportDefinition. Consumed by:
//   - prisma/seed/legacyPosPaymentMode.ts, which persists it as real
//     ImportDefinition / ImportFieldMapping / ImportValueMapping rows
//   - __tests__/imports/legacyPosPaymentMode.test.ts, which runs it through
//     the pure engine (lib/imports/engine.ts) and asserts the translation
//
// NOT wired to the live POS sales/payments runner: resolvePaymentMode()
// and runners.ts do not read it, and Payment.paymentType still comes from
// PAYMENT_MODE_MAP -- see docs/domains/imports-configurable.md on what the
// configurable path does not do. This only proves the mechanism.

import type { FieldMappingInput, ValueMappingInput } from "@/lib/imports/types";

/** The one field this demonstration definition maps. */
export const LEGACY_POS_PAYMENT_MODE_FIELD_MAPPING: FieldMappingInput = {
  sourceColumn: "Modeofpayment",
  targetField: "paymentType",
  required: false,
  sortOrder: 0,
};

/**
 * The POS's display-string payment modes -> holt's bounded PaymentMethod
 * vocabulary. Source values are exactly resolvePaymentMode()'s output
 * strings (see PAYMENT_MODE_MAP in lib/adapters/legacyPos/shared.ts) for the
 * eight modes docs/domains/imports-configurable.md names.
 */
export const LEGACY_POS_PAYMENT_MODE_VALUE_MAPPINGS: ValueMappingInput[] = [
  { targetField: "paymentType", sourceValue: "Card Connect", targetValue: "CARD" },
  { targetField: "paymentType", sourceValue: "Card Not Present", targetValue: "CARD" },
  { targetField: "paymentType", sourceValue: "Credit Note", targetValue: "STORE_CREDIT" },
  { targetField: "paymentType", sourceValue: "Marketing", targetValue: "OTHER" },
  { targetField: "paymentType", sourceValue: "Refund", targetValue: "OTHER" },
  { targetField: "paymentType", sourceValue: "Charity", targetValue: "OTHER" },
  { targetField: "paymentType", sourceValue: "Debit", targetValue: "CARD" },
  { targetField: "paymentType", sourceValue: "Other", targetValue: "OTHER" },
];
