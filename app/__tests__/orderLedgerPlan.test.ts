// __tests__/orderLedgerPlan.test.ts
//
// What an order posts to its customer's ledger, as a rule on its own
// (lib/sales/orderLedger.ts planOrderLedger). The same rule against the real
// routes and database is __tests__/integration/orderLedger.integration.test.ts.

import { planOrderLedger, type PostedForOrder } from "@/lib/sales/orderLedger";

const ADA = 7;
const BEN = 9;

const order = (over: Partial<Parameters<typeof planOrderLedger>[0]> = {}) => ({
  customerId: ADA as number | null,
  status: "ORDER",
  owed: 1000,
  paid: 0,
  ...over,
});
const held = (customerId: number, sale: number, paid = 0): PostedForOrder => ({
  customerId,
  sale,
  paid,
});

describe("an order going onto its customer's account", () => {
  it("posts what it comes to when a quote becomes an order", () => {
    expect(planOrderLedger(order(), [])).toEqual([
      { customerId: ADA, type: "SALE", amount: 1000, notes: undefined },
    ]);
  });

  it("posts nothing a second time", () => {
    expect(planOrderLedger(order(), [held(ADA, 1000)])).toEqual([]);
  });

  it("posts nothing for a quote, whatever its lines come to", () => {
    // owedOnLines gives 0 for a quote; the plan is handed that.
    expect(planOrderLedger(order({ status: "QUOTE", owed: 0 }), [])).toEqual([]);
  });

  it("posts nothing for a sale with no customer", () => {
    expect(planOrderLedger(order({ customerId: null }), [])).toEqual([]);
  });
});

describe("a sale that changes after it is an order", () => {
  it("posts the difference when a line is added", () => {
    expect(planOrderLedger(order({ owed: 1250 }), [held(ADA, 1000)])).toEqual([
      { customerId: ADA, type: "SALE", amount: 250, notes: "Order changed" },
    ]);
  });

  it("takes the difference back when a line is cancelled", () => {
    expect(planOrderLedger(order({ owed: 600 }), [held(ADA, 1000)])).toEqual([
      { customerId: ADA, type: "SALE", amount: -400, notes: "Order changed" },
    ]);
  });

  it("takes it all back when the order is cancelled, and leaves the payments", () => {
    const plan = planOrderLedger(order({ status: "CANCELLED", owed: 0, paid: 300 }), [
      held(ADA, 1000, -300),
    ]);
    expect(plan).toEqual([
      { customerId: ADA, type: "SALE", amount: -1000, notes: "Order cancelled" },
    ]);
  });

  it("takes it all back when the order goes back to a quote", () => {
    const plan = planOrderLedger(order({ status: "QUOTE", owed: 0, paid: 300 }), [
      held(ADA, 1000, -300),
    ]);
    expect(plan).toEqual([
      { customerId: ADA, type: "SALE", amount: -1000, notes: "Back to a quote" },
    ]);
  });

  it("agrees with a return's own entry: a return order is owed back", () => {
    expect(planOrderLedger(order({ status: "RETURNED", owed: -540 }), [held(ADA, -540)])).toEqual(
      [],
    );
    expect(planOrderLedger(order({ status: "RETURNED", owed: -540 }), [])).toEqual([
      { customerId: ADA, type: "SALE", amount: -540, notes: undefined },
    ]);
  });

  it("works in whole cents, so a sum that is a hair off posts nothing", () => {
    expect(planOrderLedger(order({ owed: 0.1 + 0.2 }), [held(ADA, 0.3)])).toEqual([]);
    expect(planOrderLedger(order({ owed: 1000.004 }), [held(ADA, 1000)])).toEqual([]);
    expect(planOrderLedger(order({ owed: 1000.01 }), [held(ADA, 1000)])).toEqual([
      { customerId: ADA, type: "SALE", amount: 0.01, notes: "Order changed" },
    ]);
  });
});

describe("an order that changes hands", () => {
  it("takes its sale and its payments off the old customer and puts them on the new one", () => {
    const plan = planOrderLedger(order({ customerId: BEN, paid: 300 }), [held(ADA, 1000, -300)]);
    expect(plan).toEqual([
      { customerId: ADA, type: "SALE", amount: -1000, notes: "No longer this customer's order" },
      { customerId: ADA, type: "PAYMENT", amount: 300, notes: "No longer this customer's order" },
      { customerId: BEN, type: "SALE", amount: 1000, notes: "Order moved to this customer" },
      {
        customerId: BEN,
        type: "PAYMENT",
        amount: -300,
        notes: "Payments already taken on the order",
      },
    ]);
    // Between them nothing is gained or lost.
    expect(plan.reduce((sum, p) => sum + p.amount, 0)).toBe(0);
  });

  it("only takes it off when the order is left with no customer", () => {
    expect(
      planOrderLedger(order({ customerId: null, paid: 300 }), [held(ADA, 1000, -300)]),
    ).toEqual([
      { customerId: ADA, type: "SALE", amount: -1000, notes: "No longer this customer's order" },
      { customerId: ADA, type: "PAYMENT", amount: 300, notes: "No longer this customer's order" },
    ]);
  });

  it("puts a walk-in's sale and what was paid on it onto the customer it is given", () => {
    expect(planOrderLedger(order({ paid: 400 }), [])).toEqual([
      { customerId: ADA, type: "SALE", amount: 1000, notes: undefined },
      {
        customerId: ADA,
        type: "PAYMENT",
        amount: -400,
        notes: "Payments already taken on the order",
      },
    ]);
  });

  it("moves a deposit with a quote that changes hands, and no sale", () => {
    const plan = planOrderLedger(order({ customerId: BEN, status: "QUOTE", owed: 0, paid: 200 }), [
      held(ADA, 0, -200),
    ]);
    expect(plan).toEqual([
      { customerId: ADA, type: "PAYMENT", amount: 200, notes: "No longer this customer's order" },
      {
        customerId: BEN,
        type: "PAYMENT",
        amount: -200,
        notes: "Payments already taken on the order",
      },
    ]);
  });

  it("clears every earlier holder, lowest id first, when it has moved more than once", () => {
    const plan = planOrderLedger(order({ customerId: 3 }), [held(BEN, 400), held(ADA, 600)]);
    expect(plan.map((p) => [p.customerId, p.amount])).toEqual([
      [ADA, -600],
      [BEN, -400],
      [3, 1000],
    ]);
  });
});

describe("payments the ledger already holds", () => {
  it("leaves them alone when they come to what was paid", () => {
    // A $500 payment and a $200 refund of it: $300 in hand.
    expect(planOrderLedger(order({ paid: 300 }), [held(ADA, 1000, -300)])).toEqual([]);
  });

  it("posts what is missing when a payment never reached the ledger", () => {
    expect(planOrderLedger(order({ paid: 300 }), [held(ADA, 1000, -100)])).toEqual([
      {
        customerId: ADA,
        type: "PAYMENT",
        amount: -200,
        notes: "Payments already taken on the order",
      },
    ]);
  });
});
