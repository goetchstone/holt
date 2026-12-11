// /app/src/lib/purchasing/vendorReturn.ts
//
// A return to the vendor: goods that came in on a PO go back. It is written as
// a negative PO and a negative receiving log (owner's decision; docs/domains/
// purchasing.md "Returns to the vendor"), in the caller's transaction:
//
//   - A return PO (isReturn) to the same vendor, a line for each product going
//     back at the unit cost it was bought at, its status RECEIVED_FULL: it is
//     done when the goods leave.
//   - An RL on it (isReturn), whose receipts are the units sent back, stored as
//     positive quantities as the stock journal's are: the RL says which way
//     they went (rule 60), and every amount it shows or books is negative.
//   - The units leave free stock at the place they are sent from (VENDOR_RETURN),
//     and their cost leaves the product's average at that unit cost.
//
// The vendor's credit memo is then entered on the RL like an invoice, and that
// writes the RL's journal the other way round (lib/purchasing/purchaseJournal.ts).

import type { Prisma } from "@prisma/client";
import { lockProducts, placeWhere, postMovement, type Place } from "@/lib/inventory/ledger";
import { parseQty } from "@/lib/inventory/qtyInput";
import { roundQty, toQty, QTY_EPSILON } from "@/lib/inventory/quantity";
import { notStocked } from "@/lib/inventory/stocked";
import { getBusinessTimeZone } from "@/lib/appSettings";
import { nextPoNumber } from "@/lib/purchasing/poNumber";
import { averageOutReceipt } from "@/lib/purchasing/landedCost";
import { openReceivingLog } from "@/lib/purchasing/purchaseJournal";
import { rlNumber } from "@/lib/purchasing/purchaseJournalShared";

type Tx = Prisma.TransactionClient;

export class VendorReturnError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
    this.name = "VendorReturnError";
  }
}

export interface VendorReturnInput {
  /** The PO the goods came in on. */
  poId: number;
  storeLocationId: number;
  /** The place in that store they leave from. */
  stockLocationId: number;
  lines: { purchaseOrderItemId: number; quantity: unknown }[];
  /** The vendor's return authorisation (RMA), when they gave one. */
  vendorReference?: string | null;
  userId: string;
  actor: string | null;
}

export interface VendorReturnResult {
  purchaseOrderId: number;
  poNumber: string;
  receivingLog: { id: number; number: string };
}

/** Send goods that came in on a PO back to its vendor. */
export async function returnToVendor(
  tx: Tx,
  input: VendorReturnInput,
): Promise<VendorReturnResult> {
  const po = await tx.purchaseOrder.findUnique({
    where: { id: input.poId },
    select: {
      id: true,
      poNumber: true,
      vendorId: true,
      isReturn: true,
      dropShipAddressId: true,
      lineItems: {
        select: {
          id: true,
          unitCost: true,
          partNo: true,
          productName: true,
          productId: true,
          productVariantId: true,
          product: { select: { name: true } },
        },
      },
    },
  });
  if (!po) throw new VendorReturnError("Purchase order not found.", 404);
  if (po.isReturn) throw new VendorReturnError("This is already a return to the vendor.", 409);
  if (po.dropShipAddressId !== null) {
    throw new VendorReturnError(
      "This PO was drop shipped to a customer, so none of it is in stock to send back.",
      409,
    );
  }
  const place = await tx.stockLocation.findUnique({
    where: { id: input.stockLocationId },
    select: { storeLocationId: true, name: true },
  });
  if (!place || place.storeLocationId !== input.storeLocationId) {
    throw new VendorReturnError("Choose a place in that store to send the goods from.");
  }

  const lines = input.lines.map((l) => {
    const item = po.lineItems.find((li) => li.id === Number(l.purchaseOrderItemId));
    if (!item) {
      throw new VendorReturnError(`Line ${l.purchaseOrderItemId} isn't on ${po.poNumber}.`);
    }
    const label = item.product?.name ?? item.productName ?? item.partNo ?? "A line";
    if (item.productId === null) {
      throw new VendorReturnError(`${label} isn't a catalog product, so it isn't in stock.`);
    }
    const quantity = parseQty(l.quantity);
    if (quantity === null) throw new VendorReturnError(`Enter how many of ${label} go back.`);
    return { item, productId: item.productId, quantity, label };
  });
  if (lines.length === 0) throw new VendorReturnError("Choose what goes back to the vendor.");

  const productIds = lines.map((l) => l.productId);
  await lockProducts(tx, productIds);
  const unstocked = await notStocked(tx, productIds);
  for (const l of lines) {
    const why = unstocked.get(l.productId);
    if (why) throw new VendorReturnError(`${l.label}: ${why}`);
  }
  // Free stock only: units committed to a sale stay with it.
  const from: Place = {
    storeLocationId: input.storeLocationId,
    stockLocationId: input.stockLocationId,
    salesOrderId: null,
  };
  const wanted = new Map<number, number>();
  for (const l of lines) wanted.set(l.productId, (wanted.get(l.productId) ?? 0) + l.quantity);
  for (const [productId, quantity] of wanted) {
    const held = await tx.inventoryPosition.aggregate({
      where: placeWhere(productId, from),
      _sum: { quantity: true },
    });
    const free = toQty(held._sum.quantity);
    if (free + QTY_EPSILON < quantity) {
      const label = lines.find((l) => l.productId === productId)?.label;
      throw new VendorReturnError(
        `Only ${roundQty(free)} of ${label} are free at ${place.name}; ${roundQty(quantity)} can't go back from there.`,
        409,
      );
    }
  }

  const now = new Date();
  const returnPo = await tx.purchaseOrder.create({
    data: {
      poNumber: await nextPoNumber(tx, now, await getBusinessTimeZone()),
      vendorId: po.vendorId,
      orderDate: now,
      status: "RECEIVED_FULL",
      isReturn: true,
      vendorReference: input.vendorReference?.trim() || null,
      shipToLocationId: input.storeLocationId,
      notes: `Return to the vendor of goods received on ${po.poNumber}.`,
      createdBy: input.actor,
    },
    select: { id: true, poNumber: true },
  });
  const receivingLogId = await openReceivingLog(tx, {
    purchaseOrderId: returnPo.id,
    storeLocationId: input.storeLocationId,
    receivedByUserId: input.userId,
    isReturn: true,
  });

  for (const l of lines) {
    const unitCost = Number(l.item.unitCost);
    const returnLine = await tx.purchaseOrderItem.create({
      data: {
        purchaseOrderId: returnPo.id,
        productId: l.productId,
        productVariantId: l.item.productVariantId,
        partNo: l.item.partNo,
        productName: l.item.productName,
        orderedQuantity: l.quantity,
        unitCost,
      },
      select: { id: true },
    });
    await averageOutReceipt(tx, { productId: l.productId, quantity: l.quantity, unitCost });
    await postMovement(tx, {
      productId: l.productId,
      quantity: l.quantity,
      from,
      reason: "VENDOR_RETURN",
      source: { type: "PurchaseOrder", id: returnPo.id },
      actor: input.actor,
      note: `Sent back to the vendor on ${returnPo.poNumber}`,
    });
    await tx.receivingRecord.create({
      data: {
        receivingLogId,
        purchaseOrderItemId: returnLine.id,
        purchaseOrderId: returnPo.id,
        quantityReceived: l.quantity,
        receiverUserId: input.userId,
        destinationLocationId: input.storeLocationId,
        destinationStockLocationId: input.stockLocationId,
        landedUnitCost: unitCost,
      },
    });
  }

  return {
    purchaseOrderId: returnPo.id,
    poNumber: returnPo.poNumber,
    receivingLog: { id: receivingLogId, number: rlNumber(receivingLogId) },
  };
}
