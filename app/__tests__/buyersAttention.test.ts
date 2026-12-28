// /app/__tests__/buyersAttention.test.ts

import {
  ATTENTION_SHOWN,
  attentionLists,
  isDeadMoney,
  isHiddenDemand,
  isRunningThin,
  itemsUnder,
  onHandCostOf,
  uncostedCount,
} from "@/lib/buyersAttention";
import type { BuyersNodeForCaller } from "@/lib/buyersRollup";

function node(overrides: Partial<BuyersNodeForCaller> = {}): BuyersNodeForCaller {
  return {
    id: "part:1",
    name: "Item",
    productId: 1,
    productCount: 1,
    onHand: 0,
    customerStock: 0,
    onOrder: 0,
    soldQty: 0,
    soldTotal: 0,
    stockSoldQty: 0,
    stockSoldTotal: 0,
    specialSoldQty: 0,
    specialSoldTotal: 0,
    sellThroughPct: 0,
    weeksSupply: null,
    lastSold: null,
    children: [],
    ...overrides,
  };
}

const dead = (i: number, onHandCost: number, onHand = 1) =>
  node({ id: `part:${i}`, name: `Dead ${i}`, productId: i, onHand, onHandCost, uncostedOnHand: 0 });

describe("the attention cards' lists", () => {
  it("count and total the whole list, not the rows a card shows", () => {
    const items = [10, 80, 30, 50, 20, 70, 40, 60].map((cost, i) => dead(i + 1, cost));
    const { deadMoney } = attentionLists(items, true);

    expect(deadMoney).toHaveLength(8);
    expect(deadMoney.length).toBeGreaterThan(ATTENTION_SHOWN);
    // The tied-up cost is all eight, where the top five alone come to 350.
    expect(onHandCostOf(deadMoney)).toBe(360);
    expect(deadMoney.slice(0, ATTENTION_SHOWN).map((l) => l.onHandCost)).toEqual([
      80, 70, 60, 50, 40,
    ]);
  });

  it("put dead money in order of its cost for a holder of View cost, else of units on hand", () => {
    const items = [dead(1, 500, 1), dead(2, 20, 9), dead(3, 20, 9), dead(4, 90, 4)];
    items[2].name = "Armchair";
    expect(attentionLists(items, true).deadMoney.map((l) => l.id)).toEqual([
      "part:1",
      "part:4",
      "part:3",
      "part:2",
    ]);

    const blind = items.map(({ onHandCost: _cost, uncostedOnHand: _none, ...rest }) => rest);
    expect(attentionLists(blind, false).deadMoney.map((l) => l.id)).toEqual([
      "part:3",
      "part:2",
      "part:4",
      "part:1",
    ]);
  });

  it("count an item whose stock has no cost, which the total leaves out", () => {
    const items = [dead(1, 40), { ...dead(2, 0, 3), uncostedOnHand: 3 }, dead(3, 0, 0)];
    const { deadMoney } = attentionLists(items, true);
    expect(deadMoney.map((l) => l.id)).toEqual(["part:1", "part:2"]);
    expect(onHandCostOf(deadMoney)).toBe(40);
    expect(uncostedCount(deadMoney)).toBe(1);
  });

  it("total to the cent", () => {
    expect(onHandCostOf([dead(1, 0.1), dead(2, 0.2)])).toBe(0.3);
  });

  it("take every item row: a product, or a frame when frames are rolled up", () => {
    const frame = node({ id: "frame:abc", name: "Frame", productId: null, productCount: 3 });
    const product = node({ id: "part:7", productId: 7 });
    const tree = [
      node({
        id: "dept:1",
        productId: null,
        children: [node({ id: "cat:1", productId: null, children: [frame, product] })],
      }),
    ];
    expect(itemsUnder(tree).map((l) => l.id)).toEqual(["frame:abc", "part:7"]);
  });

  it("decide each list by its own rule", () => {
    expect(isRunningThin(node({ weeksSupply: 1.9, soldQty: 4 }))).toBe(true);
    expect(isRunningThin(node({ weeksSupply: 2, soldQty: 4 }))).toBe(false);
    expect(isRunningThin(node({ weeksSupply: null, soldQty: 4 }))).toBe(false);

    expect(isDeadMoney(node({ onHand: 2, soldQty: 0 }))).toBe(true);
    expect(isDeadMoney(node({ onHand: 2, soldQty: 1 }))).toBe(false);
    expect(isDeadMoney(node({ onHand: 0, soldQty: 0 }))).toBe(false);

    expect(isHiddenDemand(node({ onHand: 0, customerStock: 1 }))).toBe(true);
    expect(isHiddenDemand(node({ onHand: 0, specialSoldQty: 2 }))).toBe(true);
    expect(isHiddenDemand(node({ onHand: 1, specialSoldQty: 2 }))).toBe(false);
  });

  it("put running thin by units sold and hidden demand by customers' units", () => {
    const items = [
      node({ id: "part:1", weeksSupply: 1, soldQty: 3 }),
      node({ id: "part:2", weeksSupply: 1, soldQty: 9 }),
      node({ id: "part:3", customerStock: 1, specialSoldQty: 1 }),
      node({ id: "part:4", customerStock: 5 }),
    ];
    const lists = attentionLists(items, false);
    expect(lists.runningThin.map((l) => l.id)).toEqual(["part:2", "part:1"]);
    expect(lists.hiddenDemand.map((l) => l.id)).toEqual(["part:4", "part:3"]);
  });
});
