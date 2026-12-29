// /app/src/lib/buyersAttention.ts
//
// The Buyers Report's attention cards: running thin, dead money and hidden
// demand. Each card counts and totals its whole list in scope and shows the top
// of it, so a figure never stops at the rows on screen. Pure, for the screen.

import type { BuyersNodeForCaller } from "@/lib/buyersRollup";
import { round2 } from "@/lib/money";

/** A selling item with less than this many weeks of stock is running thin. */
export const RUNNING_THIN_WEEKS = 2;

/** How many of each list a card shows before "Show all". */
export const ATTENTION_SHOWN = 5;

export function isRunningThin(item: BuyersNodeForCaller): boolean {
  return item.weeksSupply !== null && item.weeksSupply < RUNNING_THIN_WEEKS && item.soldQty > 0;
}

/** Stock on the floor that didn't sell in the range. */
export function isDeadMoney(item: BuyersNodeForCaller): boolean {
  return item.onHand > 0 && item.soldQty === 0;
}

/** None on the floor, yet customers are buying it: worth a floor sample. */
export function isHiddenDemand(item: BuyersNodeForCaller): boolean {
  return item.onHand === 0 && (item.customerStock > 0 || item.specialSoldQty > 0);
}

/** Every item row under these rows: a product, or a frame when frames are rolled up. */
export function itemsUnder(nodes: readonly BuyersNodeForCaller[]): BuyersNodeForCaller[] {
  const items: BuyersNodeForCaller[] = [];
  const walk = (node: BuyersNodeForCaller) => {
    if (node.children.length === 0) items.push(node);
    else for (const child of node.children) walk(child);
  };
  for (const node of nodes) walk(node);
  return items;
}

export interface AttentionLists {
  runningThin: BuyersNodeForCaller[];
  deadMoney: BuyersNodeForCaller[];
  hiddenDemand: BuyersNodeForCaller[];
}

// Ties go by name, then by code unit: localeCompare calls some distinct names
// equal (it ignores a soft hyphen), and the order must not fall back on input order.
function byName(a: BuyersNodeForCaller, b: BuyersNodeForCaller): number {
  return a.name.localeCompare(b.name) || Number(a.name > b.name) - Number(a.name < b.name);
}

function demand(item: BuyersNodeForCaller): number {
  return item.customerStock + item.specialSoldQty;
}

/** The whole lists, biggest first. Dead money goes by its cost for a holder of
 *  "View cost", by units on hand for anyone else, whose rows carry no cost. */
export function attentionLists(
  items: readonly BuyersNodeForCaller[],
  costVisible: boolean,
): AttentionLists {
  const deadMoneyOrder = costVisible
    ? (a: BuyersNodeForCaller, b: BuyersNodeForCaller) =>
        (b.onHandCost ?? 0) - (a.onHandCost ?? 0) || b.onHand - a.onHand || byName(a, b)
    : (a: BuyersNodeForCaller, b: BuyersNodeForCaller) => b.onHand - a.onHand || byName(a, b);
  return {
    runningThin: items.filter(isRunningThin).sort((a, b) => b.soldQty - a.soldQty || byName(a, b)),
    deadMoney: items.filter(isDeadMoney).sort(deadMoneyOrder),
    hiddenDemand: items
      .filter(isHiddenDemand)
      .sort((a, b) => demand(b) - demand(a) || byName(a, b)),
  };
}

/** On hand at cost across the items, to the cent. */
export function onHandCostOf(items: readonly BuyersNodeForCaller[]): number {
  return round2(items.reduce((sum, item) => sum + (item.onHandCost ?? 0), 0));
}

/** How many of the items have stock with no cost, which onHandCostOf leaves out. */
export function uncostedCount(items: readonly BuyersNodeForCaller[]): number {
  return items.filter((item) => (item.uncostedOnHand ?? 0) > 0).length;
}
