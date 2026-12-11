// /app/src/pages/api/sales/import-hd-proposal.ts
//
// Parses a Hunter Douglas proposal PDF and writes it as a quote in one request.
// Importing the same proposal again refreshes that quote; once the quote has
// become a sale the import is refused with a 409 (its lines are the sale's).
// The quote is written as read; the parser's warnings (a line cut short, an
// amount that overflowed and read as 0) come back on `proposal.warnings`, and
// the import page shows them with the quote. Whether warnings should refuse the
// import is the owner's open question.

import type { NextApiRequest, NextApiResponse } from "next";
import { prisma, TX_TIMEOUT } from "@/lib/prisma";
import { parseHDProposal } from "@/lib/pricing/hdProposalParser";
import { resolveTaxDistrict, rateForLineAmount } from "@/lib/tax/resolveTaxRate";

import { requirePermission } from "@/lib/auth/requireAuth";
import { ApiError } from "@/lib/apiResponse";
import { logError } from "@/lib/logger";
import { findOrCreateVendorId } from "@/lib/vendors/vendorByName";
import { syncOrderLedger } from "@/lib/sales/orderLedger";
import { round2 } from "@/lib/money";
export const config = { api: { bodyParser: { sizeLimit: "10mb" } } };

function splitCustomerName(fullName: string): { firstName: string; lastName: string } {
  const trimmed = fullName.trim();
  const lastSpace = trimmed.lastIndexOf(" ");
  if (lastSpace < 0) return { firstName: trimmed, lastName: "" };
  return {
    firstName: trimmed.substring(0, lastSpace),
    lastName: trimmed.substring(lastSpace + 1),
  };
}

function parseCityStateZip(csz: string): { city: string; state: string; zip: string } {
  if (!csz) return { city: "", state: "", zip: "" };
  const commaIdx = csz.indexOf(",");
  if (commaIdx < 0) return { city: csz.trim(), state: "", zip: "" };
  const city = csz.substring(0, commaIdx).trim();
  const rest = csz.substring(commaIdx + 1).trim();
  const parts = rest.split(/\s+/);
  const state = parts[0] || "";
  const zip = parts[1] || "";
  return { city, state, zip };
}

export default requirePermission(
  "admin.data",
  async (req: NextApiRequest, res: NextApiResponse, session) => {
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Method not allowed" });
    }
    const { pdfBase64 } = req.body as { pdfBase64?: string };
    if (!pdfBase64) {
      return res.status(400).json({ error: "Missing pdfBase64 field" });
    }

    const userEmail = session.user.email;

    let proposal;
    try {
      const buffer = Buffer.from(pdfBase64, "base64");
      proposal = await parseHDProposal(buffer);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to parse PDF";
      return res.status(400).json({ error: `PDF parse error: ${message}` });
    }

    if (!proposal.quoteNumber) {
      return res.status(400).json({ error: "Could not extract quote number from PDF" });
    }

    const orderno = `HD-${proposal.quoteNumber}`;

    try {
      const result = await prisma.$transaction(async (tx) => {
        // Importing a proposal again refreshes its quote. Once the quote is a
        // sale its lines are not the proposal's to replace: they carry what was
        // paid for, ordered, delivered or returned, and the delete below would
        // put them all back as new lines. Checked before anything is written.
        const existingOrder = await tx.salesOrder.findUnique({
          where: { orderno },
          select: { id: true, status: true },
        });
        if (existingOrder && existingOrder.status !== "QUOTE") {
          throw new ApiError(
            409,
            `${orderno} is no longer a quote, so the proposal was not imported over it and nothing was changed. Change the sale on its own page.`,
          );
        }

        // Find or create Hunter Douglas vendor, by an earlier name too
        // (a vendor merged away).
        const hdVendorId = await findOrCreateVendorId(tx, "Hunter Douglas", {
          data: { code: "HD", pricingModel: "FLAT" },
        });

        // Find or create Window Treatments department and Blinds & Shades category
        const dept = await tx.department.upsert({
          where: { name: "Window Treatments" },
          update: {},
          create: { name: "Window Treatments", createdBy: userEmail },
        });
        const cat = await tx.category.upsert({
          where: { name_departmentId: { name: "Blinds & Shades", departmentId: dept.id } },
          update: {},
          create: { name: "Blinds & Shades", departmentId: dept.id, createdBy: userEmail },
          // HD item lines carry no product; they sell under this category's
          // tax group (resolveTaxRate.ts "PER-LINE TAX GROUP").
          include: { taxGroup: { select: { id: true, exempt: true } } },
        });

        // Find or create LABOR-HD product
        let laborProduct = await tx.product.findFirst({
          where: { productNumber: "LABOR-HD", vendorId: hdVendorId },
        });
        if (!laborProduct) {
          laborProduct = await tx.product.create({
            data: {
              productNumber: "LABOR-HD",
              name: "Installation - Hunter Douglas",
              vendorId: hdVendorId,
              departmentId: dept.id,
              categoryId: cat.id,
              createdBy: userEmail,
            },
          });
        }

        // Find or create HD-FREIGHT product
        let freightProduct = await tx.product.findFirst({
          where: { productNumber: "HD-FREIGHT", vendorId: hdVendorId },
        });
        if (!freightProduct) {
          freightProduct = await tx.product.create({
            data: {
              productNumber: "HD-FREIGHT",
              name: "Freight - Hunter Douglas",
              vendorId: hdVendorId,
              departmentId: dept.id,
              categoryId: cat.id,
              createdBy: userEmail,
            },
          });
        }

        // Find or create customer
        const { firstName, lastName } = splitCustomerName(proposal.customer.name);
        const { city, state, zip } = parseCityStateZip(proposal.customer.cityStateZip);

        let customer = await tx.customer.findFirst({
          where: { firstName, lastName },
        });
        if (!customer) {
          customer = await tx.customer.create({
            data: { firstName, lastName, createdBy: userEmail },
          });
          // Create address if we have one
          if (proposal.customer.street || city) {
            await tx.customerAddress.create({
              data: {
                customerId: customer.id,
                address1: proposal.customer.street || "",
                city,
                state,
                zip,
                label: "Home",
                createdBy: userEmail,
              },
            });
          }
        }

        // Resolve the tax district + its active rules once for this order.
        // An HD proposal import has no store -- the PDF carries no location
        // -- so resolution here only ever reaches the customer's own
        // district override or the deployment's configured default; see
        // resolveTaxRate.ts's file header for the full resolution order and
        // why this used to hardcode one state's tax-district short name
        // (charging zero tax to every deployment outside that state).
        const taxDistrict = await resolveTaxDistrict(tx, {
          customerId: customer.id,
          storeLocationId: null,
          contextLabel: `HD proposal import (${orderno})`,
        });

        const isUpdate = !!existingOrder;

        const orderNotes = [
          `HD Quote: ${proposal.quoteNumber}`,
          proposal.sidemark ? `Sidemark: ${proposal.sidemark}` : null,
          proposal.validThrough ? `Valid through: ${proposal.validThrough}` : null,
          proposal.discountTotal ? `Discount: $${proposal.discountTotal.toFixed(2)}` : null,
        ]
          .filter(Boolean)
          .join(" | ");

        let orderId: number;

        if (existingOrder) {
          // Delete existing line items and recreate
          await tx.orderLineItem.deleteMany({ where: { salesOrderId: existingOrder.id } });
          await tx.salesOrder.update({
            where: { id: existingOrder.id },
            data: {
              customerId: customer.id,
              salesperson: proposal.salesperson || undefined,
              // Re-resolved with the lines below, so the order's exemption
              // follows the customer exactly as its rates do.
              taxDistrictId: taxDistrict.taxDistrictId,
              taxExemptReasonId: taxDistrict.taxExemptReasonId,
              orderNotes,
              updatedBy: userEmail,
            },
          });
          orderId = existingOrder.id;
        } else {
          const order = await tx.salesOrder.create({
            data: {
              orderno,
              orderDate: new Date(),
              quoteDate: new Date(),
              status: "QUOTE",
              customerId: customer.id,
              salesperson: proposal.salesperson || undefined,
              taxDistrictId: taxDistrict.taxDistrictId,
              taxExemptReasonId: taxDistrict.taxExemptReasonId,
              orderNotes,
              createdBy: userEmail,
            },
          });
          orderId = order.id;
        }

        // Create line items for each HD product
        let lineNumber = 1;
        for (const item of proposal.items) {
          const sellingPrice = item.extended || item.each * item.qty;
          // Banded per line against its own selling price (resolveTaxRate.ts
          // rateForLineAmount) -- an HD proposal carries no item-level
          // discount, so sellingPrice IS the taxable line amount.
          const lineRate = rateForLineAmount(taxDistrict.rules, sellingPrice, cat.taxGroup).rate;
          await tx.orderLineItem.create({
            data: {
              salesOrderId: orderId,
              lineNumber: lineNumber++,
              partNo: `HD-${proposal.quoteNumber}-${item.itemNumber}`,
              productName: `${item.description.substring(0, 80)} [MSRP: $${item.msrp.toFixed(2)}]`,
              netPrice: sellingPrice,
              cost: 0,
              orderedQuantity: item.qty,
              vatRate: lineRate,
              vatAmount: round2(sellingPrice * lineRate),
            },
          });
        }

        // Freight line item (freight is not taxed)
        if (proposal.totalFreight > 0) {
          await tx.orderLineItem.create({
            data: {
              salesOrderId: orderId,
              lineNumber: lineNumber++,
              productId: freightProduct.id,
              productName: "Freight",
              partNo: `HD-${proposal.quoteNumber}-FREIGHT`,
              netPrice: proposal.totalFreight,
              cost: 0,
              orderedQuantity: 1,
              vatRate: 0,
              vatAmount: 0,
            },
          });
        }

        // Installation line item (labor is not taxed)
        if (proposal.totalInstall > 0) {
          await tx.orderLineItem.create({
            data: {
              salesOrderId: orderId,
              lineNumber: lineNumber++,
              productId: laborProduct.id,
              productName: "Installation",
              partNo: `HD-${proposal.quoteNumber}-INSTALL`,
              netPrice: proposal.totalInstall,
              cost: 0,
              orderedQuantity: 1,
              vatRate: 0,
              vatAmount: 0,
            },
          });
        }

        // A quote owes nothing, but a deposit taken on it is on its customer's
        // account, and importing it again can name another customer.
        await syncOrderLedger(tx, orderId, userEmail);

        return {
          orderId,
          orderno,
          isUpdate,
          itemCount: proposal.items.length,
          proposal,
        };
      }, TX_TIMEOUT.LONG);

      return res.status(200).json(result);
    } catch (err) {
      if (err instanceof ApiError) return res.status(err.statusCode).json({ error: err.message });
      logError("HD proposal import failed", err);
      return res.status(500).json({ error: "Import failed" });
    }
  },
);
