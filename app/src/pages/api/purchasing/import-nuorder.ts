// /app/src/pages/api/purchasing/import-nuorder.ts
//
// Import a NuORDER wholesale order PDF. Parses vendor, line items with
// per-size breakdowns, creates or matches Products and ProductVariants,
// and generates a PurchaseOrder. Re-importing the same order number replaces
// the lines of that vendor's PO in place (a revised order), and is refused
// with a 409 once the PO has been built on: received against, closed, tied to
// a sale, or another vendor's (lib/purchasing/importedPurchaseOrder.ts).
//
// It parses and writes in one request, so the PO is written as read and the
// parser's warnings (a line cut short, an amount that overflowed and read as 0)
// come back with the result, or with the 400 when no item was read; the preview
// showed the same warnings before the import. Whether warnings should refuse the
// import is the owner's open question.

import type { NextApiRequest, NextApiResponse } from "next";
import { prisma, TX_TIMEOUT } from "@/lib/prisma";
import { parseNuOrderPDF } from "@/lib/pricing/nuorderParser";
import type { File as FormidableFile } from "formidable";
import fs from "fs";

import { requirePermission } from "@/lib/auth/requireAuth";
import {
  createSecureForm,
  noFileMessage,
  uploadRefusal,
  type UploadPresetName,
} from "@/lib/secureUpload";
import { pickFormFields } from "@/lib/importFormFields";
import { logError } from "@/lib/logger";
import { findOrCreateVendor } from "@/lib/vendors/vendorByName";
import {
  importReplaceTarget,
  vendorDocumentDay,
  writeImportedPo,
} from "@/lib/purchasing/importedPurchaseOrder";
import { getBusinessTimeZone } from "@/lib/appSettings";
import { businessDayStart, dayKeyToDbDate } from "@/lib/reports/businessDay";
import { PurchaseOrderError } from "@/lib/purchasing/stockPurchaseOrder";
export const config = { api: { bodyParser: false } };

const FIELD_NAMES = ["departmentId", "categoryId", "itemCategories"] as const;
const UPLOAD: UploadPresetName = "PDF";

/** The parsed form. No file when none was sent, or the preset dropped its type. */
async function parseForm(req: NextApiRequest): Promise<{
  file: FormidableFile | undefined;
  fields: Record<(typeof FIELD_NAMES)[number], string>;
}> {
  return new Promise((resolve, reject) => {
    const form = createSecureForm(UPLOAD);
    form.parse(req, (err, rawFields, files) => {
      if (err) return reject(err);
      const file = Array.isArray(files.file) ? files.file[0] : files.file;
      resolve({ file, fields: pickFormFields(rawFields, FIELD_NAMES) });
    });
  });
}

export default requirePermission(
  "purchasing.write",
  async (req: NextApiRequest, res: NextApiResponse, session) => {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

    try {
      const { file, fields } = await parseForm(req);
      if (!file) return res.status(400).json({ error: noFileMessage(UPLOAD) });
      const buffer = fs.readFileSync(file.filepath);
      const parsed = await parseNuOrderPDF(buffer);

      if (!parsed.items.length) {
        // A line cut short can be why no item was found; the page lists the warnings.
        return res
          .status(400)
          .json({ error: "No line items found in PDF", warnings: parsed.warnings });
      }

      // Find or prompt for vendor
      const vendorName = parsed.vendorName || "Unknown Vendor";
      const vendor = await findOrCreateVendor(prisma, vendorName, {
        ignoreCase: true,
        data: { pricingModel: "FLAT", createdBy: session.user?.email || "system" },
      });

      // Department and category are provided by the user from the preview step
      const departmentId = Number.parseInt(fields.departmentId as string);
      const categoryId = Number.parseInt(fields.categoryId as string);

      // Per-item category overrides: JSON map of item index -> categoryId
      let itemCategories: Record<number, number> = {};
      if (fields.itemCategories) {
        try {
          itemCategories = JSON.parse(fields.itemCategories);
        } catch {
          // ignore parse errors, use defaults
        }
      }

      if (!departmentId || Number.isNaN(departmentId)) {
        return res.status(400).json({ error: "Department is required" });
      }
      if (!categoryId || Number.isNaN(categoryId)) {
        return res.status(400).json({ error: "Category is required" });
      }

      const apparelDept = await prisma.department.findUnique({ where: { id: departmentId } });
      if (!apparelDept) return res.status(400).json({ error: "Department not found" });

      const apparelCat = await prisma.category.findUnique({ where: { id: categoryId } });
      if (!apparelCat) return res.status(400).json({ error: "Category not found" });

      // The end of the delivery window is when it's expected.
      const timeZone = await getBusinessTimeZone();
      const deliveryDay = vendorDocumentDay(parsed.deliveryEnd);
      const expectedDelivery = deliveryDay ? dayKeyToDbDate(deliveryDay) : null;
      const orderDay = vendorDocumentDay(parsed.orderDate);
      const orderDate = orderDay ? businessDayStart(orderDay, timeZone) : new Date();

      // Use the vendor's order number as the PO number
      const poNumber = parsed.poNumber || parsed.orderNumber;
      if (!poNumber) {
        return res.status(400).json({ error: "Could not extract PO or order number from PDF" });
      }

      type TxClient = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

      const result = await prisma.$transaction(async (tx: TxClient) => {
        // Importing a number again replaces the lines of this vendor's own PO,
        // in place, and only while nothing has been built on it
        // (lib/purchasing/importedPurchaseOrder.ts). Checked before anything
        // is written, so a refused import has done nothing.
        const replaceId = await importReplaceTarget(tx, poNumber, vendor);

        let productsCreated = 0;
        let variantsCreated = 0;
        const poItems: {
          productId: number;
          productVariantId: number | null;
          partNo: string;
          productName: string;
          orderedQuantity: number;
          unitCost: number;
        }[] = [];

        for (let idx = 0; idx < parsed.items.length; idx++) {
          const item = parsed.items[idx];
          const itemCatId = itemCategories[idx] || categoryId;

          // Find or create the parent product by style number + vendor
          let product = await tx.product.findFirst({
            where: {
              productNumber: item.styleNumber,
              vendorId: vendor.id,
            },
          });

          if (!product) {
            product = await tx.product.create({
              data: {
                productNumber: item.styleNumber,
                name: item.productName,
                vendorId: vendor.id,
                departmentId: apparelDept.id,
                categoryId: itemCatId,
                baseCost: item.unitPrice,
                baseRetail: item.msrp,
                isActive: true,
                createdBy: session.user?.email || "system",
              },
            });
            productsCreated++;
          }

          if (item.sizes.length > 0) {
            // Create a PO line item per size
            for (const sizeEntry of item.sizes) {
              // Find or create the variant
              let variant = await tx.productVariant.findFirst({
                where: {
                  productId: product.id,
                  size: sizeEntry.size,
                  color: item.color,
                },
              });

              if (!variant) {
                variant = await tx.productVariant.create({
                  data: {
                    productId: product.id,
                    size: sizeEntry.size,
                    color: item.color,
                    sku: `${item.styleNumber}-${item.colorCode}-${sizeEntry.size}`,
                    cost: item.unitPrice,
                    retail: item.msrp,
                    createdBy: session.user?.email || "system",
                  },
                });
                variantsCreated++;
              }

              poItems.push({
                productId: product.id,
                productVariantId: variant.id,
                partNo: `${item.styleNumber}-${item.colorCode}-${sizeEntry.size}`,
                productName: `${item.productName} - ${item.color} - ${sizeEntry.size}`,
                orderedQuantity: sizeEntry.quantity,
                unitCost: item.unitPrice,
              });
            }
          } else {
            // No size breakdown, single line item
            poItems.push({
              productId: product.id,
              productVariantId: null,
              partNo: item.styleNumber,
              productName: `${item.productName} - ${item.color}`,
              orderedQuantity: item.totalUnits,
              unitCost: item.unitPrice,
            });
          }
        }

        const po = await writeImportedPo(tx, replaceId, {
          poNumber,
          vendorId: vendor.id,
          orderDate,
          expectedDelivery,
          vendorAckNumber: parsed.orderNumber !== poNumber ? parsed.orderNumber : null,
          notes: parsed.terms ? `Terms: ${parsed.terms}` : null,
          lines: poItems,
          actor: session.user?.email || "system",
        });

        return {
          poId: po.id,
          poNumber: po.poNumber,
          vendor: vendor.name,
          itemCount: po.lineCount,
          productsCreated,
          variantsCreated,
          totalUnits: poItems.reduce((sum, pi) => sum + pi.orderedQuantity, 0),
          totalCost: poItems.reduce((sum, pi) => sum + pi.orderedQuantity * pi.unitCost, 0),
          replaced: replaceId !== null,
        };
      }, TX_TIMEOUT.LONG);

      return res.status(200).json({ ...result, warnings: parsed.warnings });
    } catch (error: unknown) {
      const refused = uploadRefusal(error, UPLOAD);
      if (refused) return res.status(refused.status).json({ error: refused.error });
      // The PO holding this number can't be replaced: say which and why.
      if (error instanceof PurchaseOrderError) {
        return res.status(error.status).json({ error: error.message });
      }
      logError("NuORDER import error", error);
      return res.status(500).json({ error: "Import failed" });
    }
  },
);
