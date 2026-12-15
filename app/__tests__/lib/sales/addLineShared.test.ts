// /app/__tests__/lib/sales/addLineShared.test.ts
//
// The order screen's Add Item (lib/sales/addLineShared.ts): a picked product
// starts at the price the add-line route judges from, a line the route would
// take as a credit is refused before it is sent, and the body sends no cost.

import {
  addLineBody,
  newOrderLine,
  newOrderLineProblem,
  type CatalogProductLookup,
} from "@/lib/sales/addLineShared";

const designer = { id: 7, name: "Designer", discountPercent: 20 };

function sofa(over: Partial<CatalogProductLookup> = {}): CatalogProductLookup {
  return {
    id: 11,
    productNumber: "SOFA-1",
    name: "Camelback Sofa",
    baseRetail: 1000,
    tradeEligible: true,
    ...over,
  };
}

describe("newOrderLine", () => {
  it("starts a walk-in's line at retail, one, floor stock, customer take", () => {
    expect(newOrderLine(sofa(), null)).toMatchObject({
      productId: 11,
      partNo: "SOFA-1",
      productName: "Camelback Sofa",
      quantity: 1,
      source: "FLOOR",
      fulfillment: "TAKE",
      price: 1000,
      retail: 1000,
      priceTyped: false,
      tradePercent: null,
    });
  });

  it("prices a trade customer's eligible line at their tier", () => {
    expect(newOrderLine(sofa(), designer)).toMatchObject({ price: 800, tradePercent: 20 });
  });

  it("leaves a product the tier can't take at retail", () => {
    expect(newOrderLine(sofa({ tradeEligible: false }), designer)).toMatchObject({
      price: 1000,
      tradePercent: null,
    });
  });

  it("leaves a sale price alone unless the store lets a tier come off it", () => {
    const onSale = sofa({ baseRetail: 900, onSale: true });
    expect(newOrderLine(onSale, designer)).toMatchObject({ price: 900, tradePercent: null });
    expect(newOrderLine({ ...onSale, tradeDiscountOnSaleItems: true }, designer)).toMatchObject({
      price: 720,
      tradePercent: 20,
    });
  });

  it("refuses a product with no retail price, never pricing it some other way", () => {
    expect(newOrderLine(sofa({ baseRetail: null }), null)).toBeNull();
    expect(newOrderLine(sofa({ baseRetail: 0 }), designer)).toBeNull();
  });

  it("names a product with no name by its number", () => {
    expect(newOrderLine(sofa({ name: "" }), null)?.productName).toBe("SOFA-1");
  });
});

describe("newOrderLineProblem", () => {
  it("takes a whole quantity of one or more at any price from zero up", () => {
    expect(newOrderLineProblem({ quantity: 1, price: 0 })).toBeNull();
    expect(newOrderLineProblem({ quantity: 3, price: 799.99 })).toBeNull();
  });

  it.each([0, -1, 1.5, Number.NaN])("refuses a quantity of %p", (quantity) => {
    expect(newOrderLineProblem({ quantity, price: 100 })).toMatch(/Quantity/);
  });

  it.each([-0.01, -1000, Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses a price of %p",
    (price) => {
      expect(newOrderLineProblem({ quantity: 1, price })).toMatch(/Price/);
    },
  );
});

describe("addLineBody", () => {
  it("sends the line's choices and unit price, the approval when there is one, and no cost", () => {
    const line = { ...newOrderLine(sofa(), designer)!, quantity: 2, source: "ORDER" as const };
    const approval = { approverId: 3, pin: "4826" };
    const body = addLineBody(line, approval);
    expect(body).toEqual({
      productName: "Camelback Sofa",
      partNo: "SOFA-1",
      productId: 11,
      quantity: 2,
      unitPrice: 800,
      source: "ORDER",
      fulfillment: "TAKE",
      discountApproval: approval,
    });
    expect(body).not.toHaveProperty("cost");
  });
});
