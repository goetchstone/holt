// /app/src/lib/consignmentSales.ts
//
// A consignment rug follows its sale: SOLD when the sale goes ahead
// (paymentService's follow-ups), back ON_FLOOR when the sale is returned (the
// sales import). The pure status rules are in lib/consignment.ts.

import { prisma } from "@/lib/prisma";
import { getVendorPrefixRules } from "@/lib/vendorPrefixService";
import { isVendorNumber, toBarcode, toVendorNumber } from "@/lib/vendorNumbering";

// When a return is processed, revert any consignment rugs back to ON_FLOOR.
// Mirrors syncConsignmentSales in reverse — called from the sales import runner
// when a RETURNED order is encountered.
// If the rug was already PAID to the vendor, it goes back ON_FLOOR but with
// creditOwed=true so the credit can be applied to the next vendor payment.
//
// Matches by the rug's tag barcode first, then by the vendor's own number
// (customerNumber), because a sold line may carry either form: the vendor's
// prefix rules (lib/vendorNumbering.ts) read both back to the rug.
export async function syncConsignmentReturns(
  lineItems: { productNumber?: string | null }[],
): Promise<void> {
  // Loaded once, not per line item.
  const prefixRules = await getVendorPrefixRules();
  for (const li of lineItems) {
    const pn = li.productNumber;
    if (!isVendorNumber(pn, prefixRules)) continue;

    // Try barcode match first, then customerNumber
    const barcode = toBarcode(pn!, prefixRules);
    let item = await prisma.consignmentItem.findUnique({ where: { barcode } });
    if (!item) {
      const cn = toVendorNumber(pn!, prefixRules);
      if (cn) {
        item = await prisma.consignmentItem.findFirst({ where: { customerNumber: cn } });
      }
    }
    if (!item) continue;

    if (item.status === "SOLD") {
      await prisma.consignmentItem.update({
        where: { id: item.id },
        data: {
          status: "ON_FLOOR",
          salesOrderId: null,
          saleDate: null,
          saleTransactionId: null,
          saleCustomerName: null,
        },
      });
    } else if (item.status === "PAID") {
      // Vendor already paid — revert to ON_FLOOR but flag as credit owed.
      // Preserve consignmentPaymentBatchId for audit trail.
      await prisma.consignmentItem.update({
        where: { id: item.id },
        data: {
          status: "ON_FLOOR",
          creditOwed: true,
          salesOrderId: null,
          saleDate: null,
          saleTransactionId: null,
          saleCustomerName: null,
        },
      });
    }
  }
}

// When a sale is confirmed, check if any line items are consignment rugs
// and mark the corresponding ConsignmentItem as SOLD with the SalesOrder link.
export async function syncConsignmentSales(
  orderId: number,
  lineItems: { product: { id: number; productNumber: string } | null }[],
  orderDate: Date,
): Promise<void> {
  // Loaded once, not per line item.
  const prefixRules = await getVendorPrefixRules();
  for (const li of lineItems) {
    if (!li.product) continue;
    const pn = li.product.productNumber;
    if (!isVendorNumber(pn, prefixRules)) continue;
    const barcode = toBarcode(pn, prefixRules);

    const item = await prisma.consignmentItem.findUnique({ where: { barcode } });
    if (!item) continue;

    // PAID item appearing on a new sale with creditOwed: the re-sale cancels
    // the credit (exchange or return-and-rebuy). Clear creditOwed but keep PAID.
    if (item.status === "PAID" && item.creditOwed) {
      await prisma.consignmentItem.update({
        where: { barcode },
        data: { creditOwed: false },
      });
      continue;
    }

    // Skip items already in a terminal sale state
    if (item.status === "SOLD" || item.status === "PAID") continue;

    // When a previously-returned item re-sells, clear creditOwed
    await prisma.consignmentItem.update({
      where: { barcode },
      data: {
        status: "SOLD",
        salesOrderId: orderId,
        saleDate: orderDate,
        ...(item.creditOwed ? { creditOwed: false } : {}),
      },
    });
  }
}
