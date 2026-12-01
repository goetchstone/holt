// /app/src/pages/api/proposals/[id]/convert-to-order.ts
//
// POST: Accept a proposal and create a SalesOrder from its line items.
// The proposal's cost/retail are used directly (not from price lists).
//
// Gated on "Work B2B proposals" (sales.proposal), like every /api/proposals
// route and both proposals pages.

import type { NextApiRequest, NextApiResponse } from "next";
import { requirePermission } from "@/lib/auth/requireAuth";
import { prisma, TX_TIMEOUT } from "@/lib/prisma";
import { logger, logError } from "@/lib/logger";
import {
  resolveTaxDistrict,
  rateForLineAmount,
  lineTaxGroupOf,
  LINE_TAX_GROUP_SELECT,
} from "@/lib/tax/resolveTaxRate";
import { getAppSettings } from "@/lib/appSettings";
import { nextOrderNumber } from "@/lib/orderNumber";
import { effectivePrefix } from "@/lib/numberingPrefix";
import { toQty } from "@/lib/inventory/quantity";
import { sellerColumns } from "@/lib/sales/orderSeller";
import { syncOrderLedger } from "@/lib/sales/orderLedger";

const round2 = (n: number): number => Math.round(n * 100) / 100;

export default requirePermission(
  "sales.proposal",
  async (req: NextApiRequest, res: NextApiResponse, session) => {
    if (req.method !== "POST") {
      res.setHeader("Allow", ["POST"]);
      return res.status(405).end();
    }

    const proposalId = Number.parseInt(req.query.id as string, 10);
    if (Number.isNaN(proposalId)) return res.status(400).json({ error: "Invalid proposal ID" });

    try {
      const settings = await getAppSettings();
      const result = await prisma.$transaction(async (tx) => {
        const proposal = await tx.proposal.findUnique({
          where: { id: proposalId },
          include: {
            lineItems: {
              orderBy: { sortOrder: "asc" },
              where: { showInOutput: true },
            },
            salesPerson: { select: { id: true, displayName: true } },
          },
        });

        if (!proposal) throw new Error("Proposal not found");
        if (proposal.salesOrderId) throw new Error("Proposal already converted to an order");
        if (proposal.lineItems.length === 0) throw new Error("Proposal has no line items");

        const now = new Date();
        const orderno = await nextOrderNumber(
          tx,
          effectivePrefix(settings, "orderNumberPrefix"),
          settings.timezone,
          now,
        );

        // Tax comes from the configured district, never a literal. A B2B
        // proposal has no selling store, so this resolves through the
        // customer's own district and then the deployment default -- see
        // lib/tax/resolveTaxRate.ts for the full order. This used to be a bare
        // rate written twice: one deployment's state tax rate compiled into
        // the product, charging every other deployment's customers that
        // state's tax.
        const taxDistrict = await resolveTaxDistrict(tx, {
          customerId: proposal.customerId,
          storeLocationId: null,
          contextLabel: `B2B proposal ${proposal.proposalNumber}`,
        });
        // The customer's exemption, from its one column (the resolver reads it).
        const isTaxExempt = taxDistrict.isExempt;

        const order = await tx.salesOrder.create({
          data: {
            orderno,
            status: "ORDER",
            orderDate: now,
            taxDistrictId: taxDistrict.taxDistrictId,
            taxExemptReasonId: taxDistrict.taxExemptReasonId,
            customerId: proposal.customerId,
            ...sellerColumns(proposal.salesPerson),
            storeLocation: "B2B",
            orderNotes: proposal.internalNotes
              ? `B2B Proposal ${proposal.proposalNumber}. ${proposal.internalNotes}`
              : `B2B Proposal ${proposal.proposalNumber}`,
            createdBy: session.user?.email ?? null,
          },
        });

        // The tax group each line's product sells under (a free-text line has none).
        const lineProducts = new Map(
          (
            await tx.product.findMany({
              where: {
                id: {
                  in: proposal.lineItems.flatMap((li) => (li.productId ? [li.productId] : [])),
                },
              },
              select: { id: true, ...LINE_TAX_GROUP_SELECT },
            })
          ).map((p) => [p.id, p]),
        );

        // Create line items from proposal
        for (let i = 0; i < proposal.lineItems.length; i++) {
          const item = proposal.lineItems[i];
          const quantity = toQty(item.quantity);
          const lineTotal = round2(Number(item.retailPrice) * quantity);
          // Banded against this line's own amount: a TaxRule may gate on
          // triggerPrice/startPrice, so the rate is per line, not per order.
          const taxGroup = lineTaxGroupOf(item.productId ? lineProducts.get(item.productId) : null);
          const lineRate = isTaxExempt
            ? 0
            : rateForLineAmount(taxDistrict.rules, lineTotal, taxGroup).rate;
          await tx.orderLineItem.create({
            data: {
              salesOrderId: order.id,
              lineNumber: i + 1,
              productId: item.productId,
              vendorStyleId: item.vendorStyleId,
              productName: item.itemName,
              partNo: item.partNumber,
              orderedQuantity: quantity,
              // LINE totals, not unit prices. ProposalLineItem.retailPrice and
              // .cost are per-unit ("$X each x N" in the proposal PDF), while
              // OrderLineItem.netPrice/cost are line totals summed directly by
              // every report (lib/pos/cartPricing.ts: "netPrice is the LINE
              // total, never the unit price"). Writing the unit price here
              // understated revenue and COGS by (quantity - 1) x unit on every
              // multi-quantity line, while tax was computed on the full line --
              // so the two disagreed on the same row.
              netPrice: lineTotal,
              cost: round2(Number(item.cost ?? 0) * quantity),
              vatRate: lineRate,
              vatAmount: round2(lineTotal * lineRate),
              selectedGrade: item.selectedGrade,
              selectedFinish: item.selectedFinish,
              selectedOptions: item.selectedOptions,
              source: "ORDER",
            },
          });
        }

        // Made an order outright, so it is owed on the customer's account from here.
        await syncOrderLedger(tx, order.id, session.user?.email ?? null);

        // Mark proposal as accepted
        await tx.proposal.update({
          where: { id: proposalId },
          data: {
            status: "ACCEPTED",
            salesOrderId: order.id,
            acceptedAt: now,
            updatedBy: session.user?.email ?? null,
          },
        });

        return { orderId: order.id, orderno, itemCount: proposal.lineItems.length };
      }, TX_TIMEOUT.SHORT);

      logger.info("Converted proposal to order", {
        proposalId,
        orderId: result.orderId,
        orderno: result.orderno,
      });

      return res.status(201).json(result);
    } catch (err: unknown) {
      if (err instanceof Error) {
        if (
          err.message.includes("not found") ||
          err.message.includes("already converted") ||
          err.message.includes("no line items")
        ) {
          return res.status(400).json({ error: err.message });
        }
      }
      logError("Failed to convert proposal to order", err);
      return res.status(500).json({ error: "Failed to convert proposal to order" });
    }
  },
);
