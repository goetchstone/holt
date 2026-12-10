// /app/src/pages/api/sales/orders/create-from-cart.ts
//
// Creates a SalesOrder from a POS or quote cart, numbered by lib/orderNumber.ts
// (<prefix>-YYMMDD-NNN, prefix from AppSettings). For CONFIGURED and CUSTOM
// line items, creates a new Product record so the item exists in the catalog
// for reporting, inventory, and reorder purposes. A GIFT_CARD line is a card
// sold or reloaded on the sale (lib/sales/giftCardLineShared.ts): owed like any
// line, but no product, stock, PO, tax or discount, and issued only when the
// sale is paid in full (lib/sales/giftCardLines.ts).

import type { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import { requirePermission } from "@/lib/auth/requireAuth";
import { sessionStaffMember } from "@/lib/auth/roleAssignment";
import { prisma } from "@/lib/prisma";
import { logError, logger } from "@/lib/logger";
import { priceCart, type CartDiscount } from "@/lib/pos/cartPricing";
import { allocate, type AllocationLine } from "@/lib/inventory/allocation";
import { resolveOrderStoreLocationId, recordShortfalls } from "@/lib/inventory/orderInventorySync";
import {
  resolveTaxDistrict,
  rateForLineAmount,
  lineTaxGroupOf,
  LINE_TAX_GROUP_SELECT,
} from "@/lib/tax/resolveTaxRate";
import { getAppSettings } from "@/lib/appSettings";
import { nextOrderNumber } from "@/lib/orderNumber";
import { effectivePrefix } from "@/lib/numberingPrefix";
import {
  DeliveryFeeError,
  customerZip,
  quoteDeliveryFee,
  setDeliveryFee,
} from "@/lib/delivery/deliveryFee";
import { deliveryFeeProblem, deliveryPieces } from "@/lib/delivery/deliveryFeeShared";
import type { CallerAccess } from "@/lib/auth/gateOptions";
import {
  type Approver,
  DiscountApprovalError,
  NO_EXTRA_ACCESS,
  type LinePolicy,
  authorizeDiscount,
  catalogLinePolicies,
  listOnlyPolicy,
  logDiscountApproval,
  recordedList,
  recordedTrade,
} from "@/lib/sales/discountApproval";
import { type DiscountLine, largestDiscountPercent } from "@/lib/sales/discountPolicyShared";
import { saleUnitCost } from "@/lib/purchasing/landedCostShared";
import { quoteHoldContext } from "@/lib/sales/quoteHolds";
import { holdDateProblem, holdDateValue, lineHoldProblem } from "@/lib/sales/quoteHoldsShared";
import { STOCKED_SELECT, isStockedProduct } from "@/lib/inventory/stocked";
import { splitPercentProblem } from "@/lib/commissionSplit";
import {
  findOrCreateInIndex,
  findOrCreateVendorId,
  findVendorsByName,
} from "@/lib/vendors/vendorByName";
import { checkGiftCardLines, type CheckedGiftCardLine } from "@/lib/sales/giftCardLines";
import { sellerColumns } from "@/lib/sales/orderSeller";
import {
  GIFT_CARD_LINE,
  isGiftCardCartLine,
  type GiftCardCartLine,
} from "@/lib/sales/giftCardLineShared";

const round2 = (n: number): number => Math.round(n * 100) / 100;

interface CartItem {
  type?: "PRODUCT" | "CONFIGURED" | "CUSTOM";
  productId?: number;
  productNumber?: string;
  quantity: number;
  unitPrice: number;
  cost?: number;
  name?: string;
  description?: string;
  vendor?: string;
  source?: string;
  fulfillment?: string;
  /** Item-level discounts, applied in order by cartPricing.priceCart. */
  discounts?: CartDiscount[];
  /** A return line; priceCart negates it and excludes it from discount allocation. */
  isReturn?: boolean;
  /**
   * Hold this line's floor stock for the customer through this day
   * ("YYYY-MM-DD", the store's day; GAP-16). The order starts as a quote, and a
   * quote commits only the lines it holds.
   */
  holdUntil?: string | null;
}

/** Exported for integration tests, which call it directly against the real
 *  Prisma client with a fake req/res + session -- requireAuthWithRole needs
 *  real cookies. Role enforcement is covered by the apiRouteAuthorization
 *  tripwire. Same pattern as inventory/snapshot/generate.ts. */
export async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
  session: Session,
  access: CallerAccess = NO_EXTRA_ACCESS,
) {
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).end(`Method ${req.method} Not Allowed`);
  }

  const {
    customerId,
    items,
    storeLocation,
    orderNotes,
    deliveryMethod,
    orderDiscount,
    deliveryFee,
    discountApproval,
    splitWithId,
    splitPercent,
  } = req.body as {
    customerId?: number | null;
    /** The goods, and any gift card sold or reloaded on the sale. */
    items: (CartItem | GiftCardCartLine)[];
    storeLocation?: string;
    orderNotes?: string;
    deliveryMethod?: "TAKEN" | "PICKUP" | "DELIVERY";
    orderDiscount?: CartDiscount | null;
    /** The delivery fee to charge: the zone's, or what staff set (GAP-09). */
    deliveryFee?: number | null;
    /** A manager's PIN, when the sale's discount needs one (GAP-06). */
    discountApproval?: unknown;
    /** A colleague who wrote the sale too (GAP-07): credited the rest of it. */
    splitWithId?: number | null;
    /** The seller's share of a split sale; the store's default when absent. */
    splitPercent?: number;
  };

  // A gift card line is not goods: it's priced, taxed, discounted and stocked
  // as nothing, and written after the goods with its own amount.
  const goods = (Array.isArray(items) ? items : []).filter(
    (item): item is CartItem => !isGiftCardCartLine(item),
  );
  const requestProblem = await cartRequestProblem({ items, goods, deliveryMethod, deliveryFee });
  if (requestProblem) return res.status(400).json({ error: requestProblem });
  const cards = await checkGiftCardLines(
    items.filter(isGiftCardCartLine),
    goods.some((item) => item.isReturn),
  );
  if ("error" in cards) return res.status(400).json({ error: cards.error });
  const split = await saleSplitProblem({
    splitWithId,
    splitPercent,
    sellerEmail: session.user?.email ?? null,
    access,
  });
  if (split) return res.status(split.status).json({ error: split.error });
  const chargesDelivery = deliveryFee != null && deliveryFee !== 0;

  // Each line's list price (and on a line the customer's trade tier applies
  // to, the price it entitles them to), and the deepest discount the sale
  // gives, judged before anything is written: a manager's PIN is checked on its own, outside
  // the sale's transaction, so a wrong try counts even when the sale is refused
  // (lib/sales/discountApproval.ts).
  const cartItems = goods.map((item) => ({
    unitPrice: item.unitPrice,
    quantity: Math.abs(item.quantity),
    discounts: item.discounts,
    isReturn: item.isReturn,
  }));
  let policies: LinePolicy[];
  let discount: { percent: number; approver: Approver | null };
  try {
    ({ policies, discount } = await judgeCartDiscount({
      customerId: customerId ?? null,
      items: goods,
      netPrices: priceCart(cartItems, { orderDiscount }).items.map((l) => l.netPrice),
      delivery:
        deliveryMethod === "DELIVERY"
          ? { customerId: customerId ?? null, charged: deliveryFee ?? 0 }
          : null,
      access,
      approval: discountApproval,
    }));
  } catch (error) {
    if (error instanceof DiscountApprovalError) {
      return res.status(error.status).json(error.body);
    }
    logError("Create order from cart: discount check", error);
    return res.status(500).json({ error: "Failed to create order" });
  }

  try {
    const settings = await getAppSettings();
    const order = await prisma.$transaction(async (tx) => {
      const now = new Date();
      const orderno = await nextOrderNumber(
        tx,
        effectivePrefix(settings, "orderNumberPrefix"),
        settings.timezone,
        now,
      );

      // Pre-load existing products (for PRODUCT-type items and as source for CONFIGURED items)
      const allProductIds = goods.filter((i) => i.productId).map((i) => i.productId!);
      const existingProducts = await tx.product.findMany({
        where: { id: { in: allProductIds } },
        select: {
          id: true,
          productNumber: true,
          name: true,
          vendorId: true,
          departmentId: true,
          categoryId: true,
          typeId: true,
          baseCost: true,
          landedCost: true,
          imageUrl: true,
          ...LINE_TAX_GROUP_SELECT,
        },
      });
      const productMap = new Map(existingProducts.map((p) => [p.id, p]));

      // Resolve vendor IDs for configured/custom items, by an earlier name
      // too (a vendor merged away). Keyed lowercased, as findOrCreateInIndex
      // reads it.
      const vendorNames = [...new Set(goods.filter((i) => i.vendor).map((i) => i.vendor!))];
      const found = await findVendorsByName(tx, vendorNames, { ignoreCase: true });
      const vendorMap = new Map([...found].map(([name, v]) => [name.toLowerCase(), v.id]));

      // Resolve salesperson from the session's own staff row (by User id, never email)
      const staff = await sessionStaffMember(session, { id: true, displayName: true }, tx);

      // Resolve the store this sale belongs to BEFORE pricing -- tax
      // resolution needs its taxDistrictId, and inventory allocation
      // (further down) needs its id too, so one lookup now replaces what
      // used to be a second, separate one there.
      const storeLocationId = await resolveOrderStoreLocationId(storeLocation, tx);

      // Resolve the tax district + its active rules once for the whole
      // order: customer exemption, then the customer's own district
      // override, then this store's district, then the deployment's
      // configured default -- see resolveTaxRate.ts's file header for why
      // the old hardcoded state short-name here charged zero tax to every
      // deployment outside that one state.
      const taxDistrict = await resolveTaxDistrict(tx, {
        customerId,
        storeLocationId,
        contextLabel: storeLocation || "(no store on order)",
      });

      // Price the whole cart through the shared module so this order's
      // numbers can never diverge from what the POS charged the customer.
      // `item.quantity` here may already be negative for a return (see the
      // client's create-from-cart call), but priceCart derives sign from
      // `isReturn` itself -- feeding it a pre-negated quantity would negate
      // twice, so it's normalized to a magnitude first. `orderedQuantity`
      // below still stores the signed value; only the money math changes.
      //
      // Tax is banded per line (TaxRule.triggerPrice/startPrice/stopPrice
      // against the DISCOUNTED line amount), and a line's own band can only
      // be known once item + order discounts are applied to it -- so this
      // prices the cart once untaxed to learn each line's netPrice, resolves
      // that line's rate against it, then prices it again with per-line
      // rates. netPrice never depends on tax, so both passes agree on every
      // field except vatAmount/taxAmount; this is the one pricing function
      // called twice, not a second pricing path (cartPricing.ts's own header
      // is exactly the "don't reintroduce a second implementation" rule).
      // Each line sells under its product's tax group (a CUSTOM or CONFIGURED
      // line: its source product's, which the minted product inherits below).
      const untaxed = priceCart(cartItems, { orderDiscount });
      const lineRates = untaxed.items.map((line, i) => {
        const product = goods[i].productId ? productMap.get(goods[i].productId!) : null;
        return rateForLineAmount(taxDistrict.rules, line.netPrice, lineTaxGroupOf(product)).rate;
      });
      const priced = priceCart(cartItems, { taxRate: lineRates, orderDiscount });

      // Build line items, creating products as needed
      const lineItemData = [];

      for (let idx = 0; idx < goods.length; idx++) {
        const item = goods[idx];
        const itemType = item.type || "PRODUCT";
        let productId = item.productId || null;
        let partNo = item.productNumber || null;
        let productName = item.name || null;

        if (itemType === "PRODUCT" && productId) {
          // Existing product -- use catalog data
          const existing = productMap.get(productId);
          if (existing) {
            partNo = existing.productNumber;
            productName = item.name || existing.name;
          }
        } else if (itemType === "CONFIGURED" || itemType === "CUSTOM") {
          // For configured items, inherit dept/category from the source product.
          // For custom items or when source is missing, use a fallback.
          const sourceProduct = productId ? productMap.get(productId) : null;
          const resolvedVendorId = item.vendor
            ? vendorMap.get(item.vendor.toLowerCase()) || sourceProduct?.vendorId
            : sourceProduct?.vendorId;

          // Ensure we have a vendor -- create one if the name was provided but
          // not found. It goes into the map, so a second line naming the same
          // new vendor finds it rather than creating it again.
          let finalVendorId = resolvedVendorId || null;
          if (!finalVendorId && item.vendor) {
            finalVendorId = await findOrCreateInIndex(tx, vendorMap, item.vendor, {
              createdBy: session.user?.email || null,
            });
          }

          // Fall back to an "Uncategorized" department/category if source product unavailable
          const deptId =
            sourceProduct?.departmentId || (await getOrCreateDefault(tx, "department"));
          const catId = sourceProduct?.categoryId || (await getOrCreateDefault(tx, "category"));

          // Generate a unique product number
          const baseNumber = partNo || item.name?.substring(0, 20).replace(/\s+/g, "-") || "CUSTOM";
          const timestamp = Date.now().toString(36).toUpperCase();
          const uniqueNumber = `${baseNumber}-${timestamp}`;

          const newProduct = await tx.product.create({
            data: {
              productNumber: uniqueNumber,
              name: productName || "Custom Item",
              description: item.description || null,
              vendorId: finalVendorId || (await getOrCreateDefaultVendor(tx)),
              departmentId: deptId,
              categoryId: catId,
              // The source's own tax-group override; the category's group
              // follows from categoryId. This line was taxed under it above.
              taxGroupId: sourceProduct?.taxGroup?.id ?? null,
              typeId: sourceProduct?.typeId || null,
              // The picture of what it was configured from, so its invoice
              // line prints it (GAP-07, lib/sales/linePicture.ts). Not the
              // vendor style itself: editing a style rewrites the name and
              // retail of every product linked to it (pricing/styles/[id]),
              // and this one keeps the price it was sold at.
              imageUrl: sourceProduct?.imageUrl ?? null,
              baseCost: item.cost ?? 0,
              baseRetail: item.unitPrice,
              // Where it came from, nothing more (DECISIONS 34): new, so it has
              // no stock, and its units come in on its PO committed to this
              // sale. Once here it is stock like any other item.
              madeToOrder: true,
              createdBy: session.user?.email || null,
            },
          });

          productId = newProduct.id;
          partNo = newProduct.productNumber;
        }

        // A catalog product sells at what it cost Holt -- its landed cost, else
        // its catalog cost (productCost, GAP-02) -- whatever the screen sent. A
        // configured or custom line carries the configurator's cost.
        const itemCost = saleUnitCost(
          itemType === "PRODUCT" && productId ? productMap.get(productId) : undefined,
          item.cost,
        );

        lineItemData.push({
          // Carried for the allocation filter below, not persisted -- a
          // made-to-order line must never draw down floor stock.
          itemType,
          lineNumber: idx + 1,
          productId,
          productName: productName || "Unknown",
          partNo: partNo || "",
          orderedQuantity: item.quantity,
          // netPrice/vatAmount come from priceCart, not a re-derivation here --
          // that duplication is exactly how the client and server used to
          // disagree. netPrice already reflects item + order discounts.
          netPrice: priced.items[idx].netPrice,
          // What it was listed at, so the saving can be shown (GAP-06), and
          // the trade tier when the line got its price.
          ...recordedList(policies[idx]),
          ...(item.isReturn
            ? {}
            : recordedTrade(policies[idx], {
                quantity: Math.abs(item.quantity),
                netPrice: priced.items[idx].netPrice,
              })),
          // itemCost is per-unit (the product's cost, or the configurator's);
          // OrderLineItem.cost stores the LINE total, like netPrice.
          cost: itemCost * item.quantity,
          barcode: "",
          // This line's own resolved rate, not a single order-wide figure --
          // a banded district can legitimately tax two lines on the same
          // order differently (see resolveTaxRate.ts's rateForLineAmount).
          vatRate: lineRates[idx],
          vatAmount: priced.items[idx].vatAmount,
          selectedGrade: item.description || null,
          source: item.source || null,
          fulfillment: item.fulfillment || null,
          holdUntil: item.holdUntil ? holdDateValue(item.holdUntil) : null,
        });
      }

      // The gift cards, after the goods (cardLineRows).
      lineItemData.push(...cardLineRows(cards.lines, goods.length));
      const cardTotal = round2(cards.lines.reduce((sum, card) => sum + card.amount, 0));

      const created = await tx.salesOrder.create({
        data: {
          orderno,
          orderDate: now,
          quoteDate: now,
          status: "QUOTE",
          customerId: customerId || null,
          taxDistrictId: taxDistrict.taxDistrictId,
          taxExemptReasonId: taxDistrict.taxExemptReasonId,
          ...sellerColumns(staff, session.user?.email ?? null),
          storeLocation: storeLocation || null,
          // The store by id, as resolved above. Everything that taxes this
          // order later -- an added line, a re-rated quote, its delivery fee
          // -- resolves the district from storeLocationId; without it they
          // fell back to the deployment default, or charged 0% with none set.
          storeLocationId,
          orderNotes: orderNotes || null,
          deliveryMethod: deliveryMethod || null,
          // Written with a colleague (GAP-07): the seller is credited their
          // share, the partner the rest (lib/commissionSplit.ts).
          ...(splitWithId != null
            ? { splitWithId, splitPercent: splitPercent ?? settings.defaultSplitPercent }
            : {}),
          createdBy: session.user?.email || null,
          totalTax: priced.taxAmount,
          // NOTE: SalesOrder/OrderLineItem have no discount column, so the
          // discount amount is not persisted as its own field -- it's only
          // recoverable as subtotal minus the sum of line netPrice. Adding
          // one is a schema change out of scope here; flagging it rather
          // than adding a migration.
          lineItems: {
            // Strip itemType -- it drives the allocation filter above and is
            // not an OrderLineItem column.
            create: lineItemData.map(({ itemType: _itemType, ...line }) => line),
          },
        },
        select: {
          id: true,
          orderno: true,
          status: true,
        },
      });

      // Commit the stock this quote holds, in the same transaction as the
      // order write -- allocation that isn't atomic with the order is how
      // stock gets committed to an order that then fails to save. The order
      // starts as a quote, and a quote commits only the lines it holds
      // (GAP-16, lib/sales/quoteHoldsShared.ts); the rest commit when it
      // becomes an order (promoteQuoteToOrder, at its first payment). A held
      // line is a catalog product drawn from stock (cartHoldProblem), never a
      // made-to-order line, which mints a product with no stock. Never fails
      // the sale -- if the store location can't be resolved, skip and log
      // instead. (storeLocationId was already resolved above, for tax.)
      if (storeLocationId != null) {
        const allocationLines: AllocationLine[] = lineItemData
          .filter(
            (item) =>
              item.productId != null && item.itemType === "PRODUCT" && item.holdUntil != null,
          )
          .map((item) => ({
            productId: item.productId as number,
            quantity: item.orderedQuantity,
            storeLocationId,
            // Taken today: committed at this store, the floor piece first.
            takeWith: item.fulfillment === "TAKE" || deliveryMethod === "TAKEN",
          }));

        if (allocationLines.length > 0) {
          const allocationResult = await allocate(created.id, allocationLines, tx);
          await recordShortfalls(created.id, allocationResult.shortfalls, tx);
        }
      } else {
        logger.warn("Inventory allocation skipped -- storeLocationId could not be resolved", {
          orderId: created.id,
          storeLocation,
        });
      }

      // The delivery fee is a line of its own, written the one way every
      // writer writes it (lib/delivery/deliveryFee.ts). It is not goods, so
      // it was never in the cart priced above or the stock allocated.
      const delivery = chargesDelivery
        ? await setDeliveryFee(tx, {
            orderId: created.id,
            amount: deliveryFee,
            actor: session.user?.email || null,
          })
        : null;
      if (discount.approver) {
        await logDiscountApproval(tx, {
          orderId: created.id,
          approver: discount.approver,
          percent: discount.percent,
          changedBy: session.user?.email || null,
        });
      }
      const feeAmount = delivery?.amount ?? 0;
      const feeTax = delivery?.taxAmount ?? 0;

      return {
        ...created,
        // The cards are in the subtotal, so subtotal - discount + delivery +
        // tax is the total the register shows and charges.
        subtotal: round2(priced.subtotal + cardTotal),
        orderDiscountAmount: priced.orderDiscountAmount,
        deliveryFee: feeAmount,
        taxAmount: round2(priced.taxAmount + feeTax),
        total: round2(priced.total + cardTotal + feeAmount + feeTax),
      };
    });

    // The register offers to go ahead with nothing paid only where the store
    // allows it, and never on a sale with a gift card: that is paid in full
    // (owner decision, DECISIONS.md #57), and its card goes live when it is.
    return res.status(201).json({
      ...order,
      allowSaleWithoutPayment: settings.allowSaleWithoutPayment && cards.lines.length === 0,
    });
  } catch (error) {
    if (error instanceof DeliveryFeeError) {
      return res.status(error.status).json({ error: error.message });
    }
    logError("Create order from cart error", error);
    return res.status(500).json({ error: "Failed to create order" });
  }
}

export default requirePermission("sales.write", handler, {
  also: ["sales.discount", "sales.reassign"],
});

/**
 * The order lines for the sale's gift cards, numbered after its goods. The
 * card's amount is the line: no discount share and no tax (a card sold for
 * less than it holds puts money on it nobody paid), and no product, so no
 * stock, PO or delivery piece. The card itself is issued when the sale is
 * paid in full (lib/sales/giftCardLines.ts).
 */
function cardLineRows(cards: CheckedGiftCardLine[], goodsCount: number) {
  return cards.map((card, k) => ({
    itemType: GIFT_CARD_LINE,
    lineNumber: goodsCount + k + 1,
    productId: null,
    productName: card.productName,
    partNo: "",
    orderedQuantity: 1,
    netPrice: card.amount,
    listPrice: card.amount,
    cost: 0,
    barcode: "",
    vatRate: 0,
    vatAmount: 0,
    selectedGrade: null,
    source: null,
    fulfillment: null,
    holdUntil: null,
    giftCardNumber: card.giftCardNumber,
  }));
}

/** What is wrong with the cart as sent, before anything is priced or written; null when nothing. */
/**
 * Why a sale can't be split as asked, or null (GAP-07). Splitting moves
 * commission, so it takes "Reassign salesperson", as changing it on the order
 * does; the partner is someone else on the staff, still working; the share is
 * 1-99 (lib/commissionSplit.ts).
 */
async function saleSplitProblem(input: {
  splitWithId: number | null | undefined;
  splitPercent: number | undefined;
  sellerEmail: string | null;
  access: CallerAccess;
}): Promise<{ status: 400 | 403; error: string } | null> {
  if (input.splitWithId == null) {
    return input.splitPercent === undefined
      ? null
      : { status: 400, error: "A split share needs someone to split the sale with." };
  }
  if (!input.access.holds["sales.reassign"]) {
    return {
      status: 403,
      error: "Splitting a sale takes the Reassign salesperson permission; a manager can add it.",
    };
  }
  if (typeof input.splitWithId !== "number" || !Number.isInteger(input.splitWithId)) {
    return { status: 400, error: "splitWithId must be a staff id, or null." };
  }
  if (input.splitPercent !== undefined) {
    const problem = splitPercentProblem(input.splitPercent);
    if (problem) return { status: 400, error: problem };
  }
  const partner = await prisma.staffMember.findUnique({
    where: { id: input.splitWithId },
    select: { email: true, isActive: true, displayName: true },
  });
  if (!partner) return { status: 400, error: "The split partner isn't on the staff." };
  if (!partner.isActive)
    return { status: 400, error: `${partner.displayName} no longer works here.` };
  if (input.sellerEmail && partner.email === input.sellerEmail) {
    return { status: 400, error: "A sale can't be split with the person selling it." };
  }
  return null;
}

async function cartRequestProblem(input: {
  items: unknown[] | undefined;
  /** The cart's lines that aren't gift cards: the ones a hold can be on. */
  goods: CartItem[];
  deliveryMethod: string | undefined;
  deliveryFee: number | null | undefined;
}): Promise<string | null> {
  const { items, goods, deliveryMethod, deliveryFee } = input;
  if (!items || !Array.isArray(items) || items.length === 0) {
    return "Cart must contain at least one item";
  }
  if (deliveryFee != null && deliveryFee !== 0) {
    if (deliveryMethod !== "DELIVERY") return "A delivery fee needs Delivery as the conveyance.";
    const feeProblem = deliveryFeeProblem(deliveryFee);
    if (feeProblem) return feeProblem;
  }
  return cartHoldProblem(goods);
}

/**
 * Why a cart's holds can't stand, or null (GAP-16): a hold is on a catalog
 * product drawn from stock, sold rather than returned and not special-ordered,
 * and ends no later than the store's longest hold allows.
 */
async function cartHoldProblem(items: CartItem[]): Promise<string | null> {
  const held = items.filter((item) => item.holdUntil != null);
  if (held.length === 0) return null;
  const ctx = await quoteHoldContext();
  const products = new Map(
    (
      await prisma.product.findMany({
        where: { id: { in: held.flatMap((i) => (i.productId ? [i.productId] : [])) } },
        select: { id: true, ...STOCKED_SELECT },
      })
    ).map((p) => [p.id, p]),
  );
  for (const item of held) {
    if (item.isReturn || !(item.quantity > 0)) return "A return line can't be held.";
    const product =
      (item.type || "PRODUCT") === "PRODUCT" && item.productId
        ? products.get(item.productId)
        : undefined;
    const problem =
      lineHoldProblem({
        lineItemStatus: "ACTIVE",
        source: item.source ?? null,
        stocked: product ? isStockedProduct(product) : null,
      }) ?? holdDateProblem(item.holdUntil, ctx);
    if (problem) return problem;
  }
  return null;
}

/** Each line's policy, the sale's deepest discount, and who approved it. */
async function judgeCartDiscount(input: {
  customerId: number | null;
  items: CartItem[];
  netPrices: number[];
  delivery: { customerId: number | null; charged: number } | null;
  access: CallerAccess;
  approval: unknown;
}): Promise<{ policies: LinePolicy[]; discount: { percent: number; approver: Approver | null } }> {
  const policies = await cartLinePolicies(prisma, input.items, input.customerId);
  const percent = await cartDiscountPercent({
    items: input.items,
    baselineUnits: policies.map((p) => p.baselineUnit),
    netPrices: input.netPrices,
    delivery: input.delivery,
  });
  const approver = await authorizeDiscount(prisma, {
    percent,
    access: input.access,
    approval: input.approval,
  });
  return { policies, discount: { percent, approver } };
}

/**
 * Each cart line's policy (lib/sales/discountApproval.ts catalogLinePolicies):
 * a catalog product's price, and the customer's trade tier where it applies. A
 * configured or custom line is priced by hand, so it is listed at its own price.
 */
function cartLinePolicies(
  db: typeof prisma,
  items: CartItem[],
  customerId: number | null,
): Promise<LinePolicy[]> {
  return catalogLinePolicies(
    db,
    items.map((item) => ({
      productId: (item.type || "PRODUCT") === "PRODUCT" ? (item.productId ?? null) : null,
      fallback: listOnlyPolicy(item.unitPrice),
    })),
    { customerId },
  );
}

/**
 * The deepest discount the sale gives: each line sold (returns are not
 * discounts) against its baseline -- its list, or the price the customer's
 * trade tier entitles them to -- and a delivery fee charged below its zone's.
 */
async function cartDiscountPercent(input: {
  items: CartItem[];
  baselineUnits: number[];
  netPrices: number[];
  delivery: { customerId: number | null; charged: number } | null;
}): Promise<number> {
  const lines: DiscountLine[] = [];
  input.items.forEach((item, i) => {
    if (item.isReturn) return;
    lines.push({
      listUnit: input.baselineUnits[i],
      quantity: Math.abs(item.quantity),
      netPrice: input.netPrices[i],
    });
  });
  if (input.delivery) {
    const quote = await quoteDeliveryFee(prisma, {
      zip: await customerZip(prisma, input.delivery.customerId),
      pieces: deliveryPieces(
        input.items.map((i) => ({ quantity: i.quantity, goods: true, isReturn: i.isReturn })),
      ),
    });
    if (quote.amount != null) {
      lines.push({ listUnit: quote.amount, quantity: 1, netPrice: input.delivery.charged });
    }
  }
  return largestDiscountPercent(lines);
}

// Finds or creates a default "Uncategorized" department or category
async function getOrCreateDefault(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  type: "department" | "category",
): Promise<number> {
  if (type === "department") {
    const existing = await tx.department.findFirst({ where: { name: "Uncategorized" } });
    if (existing) return existing.id;
    const created = await tx.department.create({ data: { name: "Uncategorized" } });
    return created.id;
  }
  // category requires a departmentId
  const deptId = await getOrCreateDefault(tx, "department");
  const existing = await tx.category.findFirst({ where: { name: "Uncategorized" } });
  if (existing) return existing.id;
  const created = await tx.category.create({
    data: { name: "Uncategorized", departmentId: deptId },
  });
  return created.id;
}

async function getOrCreateDefaultVendor(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
): Promise<number> {
  return findOrCreateVendorId(tx, "Custom");
}
