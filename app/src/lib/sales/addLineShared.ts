// /app/src/lib/sales/addLineShared.ts
//
// A catalog product added to an existing quote or order from its screen
// (POST /api/sales/orders/[id]/line-items), and the per-line choices New Quote
// offers too. Pure and client-safe: the route taxes, costs and judges the line
// again whatever the screen sends.

import { catalogRetailPrice } from "@/lib/pos/cartPricing";
import {
  type CustomerTradeTier,
  type TierLookupFields,
  type TierPricedLine,
  priceLineForTier,
  tierFieldsFromLookup,
} from "@/lib/pricing/tradeTier";
import type { DiscountApproval } from "@/lib/sales/discountPolicyShared";

/** Where a line's piece comes from. Anything but FLOOR raises a PO (lib/sales/salePos.ts). */
export type LineSource = "FLOOR" | "ORDER";
/** How a line's piece reaches the customer. */
export type LineFulfillment = "TAKE" | "PICKUP" | "DELIVERY";

export const LINE_SOURCE_LABELS: Record<LineSource, string> = {
  FLOOR: "Floor Stock",
  ORDER: "Special Order",
};

export const LINE_FULFILLMENT_LABELS: Record<LineFulfillment, string> = {
  TAKE: "Customer Take",
  PICKUP: "Pickup",
  DELIVERY: "Delivery",
};

/** A product as the product search answers it (GET /api/products). */
export interface CatalogProductLookup extends TierLookupFields {
  id: number;
  productNumber: string;
  name: string;
  baseRetail?: number | string | null;
}

/** A line being added to an order, priced the way New Quote prices one. */
export interface NewOrderLine extends TierPricedLine {
  productId: number;
  partNo: string;
  productName: string;
  quantity: number;
  source: LineSource;
  fulfillment: LineFulfillment;
}

/**
 * A picked product at its retail today, then the customer's tier, with New
 * Quote's defaults (one, floor stock, customer take). Null when it has no
 * retail price: the caller refuses it with noRetailPriceMessage.
 */
export function newOrderLine(
  product: CatalogProductLookup,
  tier: CustomerTradeTier | null,
): NewOrderLine | null {
  const retail = catalogRetailPrice(product);
  if (retail === null) return null;
  return priceLineForTier<NewOrderLine>(
    {
      productId: product.id,
      partNo: product.productNumber,
      productName: product.name || product.productNumber,
      quantity: 1,
      source: "FLOOR",
      fulfillment: "TAKE",
      ...tierFieldsFromLookup(product, retail),
    },
    tier,
  );
}

/**
 * Why the line can't be sent, or null. The route takes any number, and a
 * negative quantity or price would put a credit on the order with no PIN.
 */
export function newOrderLineProblem(line: Pick<NewOrderLine, "quantity" | "price">): string | null {
  if (!Number.isInteger(line.quantity) || line.quantity < 1) {
    return "Quantity must be a whole number, 1 or more.";
  }
  if (!Number.isFinite(line.price) || line.price < 0) return "Price can't be below zero.";
  return null;
}

/**
 * The add-line route's body. No cost: the route would take a sent cost over
 * what the product cost the store (its landed cost).
 */
export function addLineBody(line: NewOrderLine, discountApproval?: DiscountApproval) {
  return {
    productName: line.productName,
    partNo: line.partNo,
    productId: line.productId,
    quantity: line.quantity,
    unitPrice: line.price,
    source: line.source,
    fulfillment: line.fulfillment,
    discountApproval,
  };
}
