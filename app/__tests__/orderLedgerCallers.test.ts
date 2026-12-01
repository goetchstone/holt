// __tests__/orderLedgerCallers.test.ts
//
// What a customer owes on an order is on their account from the moment a
// quote becomes an order, and has to follow the order after that. It follows
// through one function, syncOrderLedger (lib/sales/orderLedger.ts), which each
// path that can change the figure calls in the transaction that changes it.
// A path that does not call it leaves the account wrong with nothing saying
// so until the daily balance check (CLAUDE.md rule 42).
//
// What changes the figure: an order's status, its customer, and the money or
// the status of its lines. So the set is every file that writes a SalesOrder
// or an OrderLineItem, found by searching for the writes, not by listing the
// routes someone remembered (principle 3). Each is here once: either it calls
// the function, or it says why it has no need to (rule 65). The test fails
// both ways: a writer that is not listed, a listed file that no longer
// writes, a file listed as calling that does not, and one listed as having no
// need that calls it anyway.
//
// This reads source text, so it shows that a file calls the function, not
// that every change in the file is followed. That is
// __tests__/integration/orderLedger.integration.test.ts, against the real
// routes and database.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const APP = join(__dirname, "..");
const ROOTS = ["src", "scripts", "prisma/seed"];

const WRITES = new RegExp(
  String.raw`\b(salesOrder|orderLineItem)\.(create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\(` +
    String.raw`|(UPDATE|INSERT INTO|DELETE FROM)\s+\\?"(SalesOrder|OrderLineItem)\\?"`,
);
const CALLS = /\bsyncOrderLedger\(/;

const CALLS_IT = "calls";

/** Every file that writes an order or a line: "calls", or why it need not. */
const WRITERS: Record<string, string> = {
  // A quote becomes an order.
  "src/lib/sales/quoteHolds.ts": CALLS_IT,
  // Status and customer, from the order's page.
  "src/pages/api/sales/orders/[id].ts": CALLS_IT,
  // A line added; a line changed, cancelled, replaced or removed.
  "src/pages/api/sales/orders/[id]/line-items.ts": CALLS_IT,
  "src/pages/api/sales/orders/[id]/line-items/[lineItemId].ts": CALLS_IT,
  // The order cancelled.
  "src/lib/sales/cancelOrder.ts": CALLS_IT,
  // The delivery fee is a line.
  "src/lib/delivery/deliveryFee.ts": CALLS_IT,
  // Handed over, which a quote can be without ever being promoted.
  "src/lib/fulfilment/handover.ts": CALLS_IT,
  // Made an order outright.
  "src/pages/api/proposals/[id]/convert-to-order.ts": CALLS_IT,
  // A quote imported again can name another customer, and a deposit follows it.
  "src/pages/api/sales/import-hd-proposal.ts": CALLS_IT,

  "src/lib/fulfilment/undoHandover.ts":
    "Reopens a handed-over order as an order. Both are sales, so what is owed is the same; its line writes are fulfilled quantities.",
  "src/lib/returns/bookReturn.ts":
    "Creates the return's own order and posts that order's SALE itself, in the same transaction, for the figure the sync would post. The integration test holds the two to each other.",
  "src/lib/sales/duplicateOrder.ts":
    "Creates a quote. A quote owes nothing and this one has no payments yet.",
  "src/pages/api/sales/orders/create-from-cart.ts":
    "Creates a quote. It becomes an order through promoteQuoteToOrder, which posts it.",
  "src/pages/api/returns/[id]/exchange.ts":
    "Creates a quote for the exchange. It becomes an order through promoteQuoteToOrder.",
  "src/pages/api/service/house-calls/index.ts":
    "Creates a quote for the house call. It becomes an order through promoteQuoteToOrder.",
  "src/lib/tax/rerateQuoteTax.ts":
    "Re-rates a quote's tax. Its one caller is the order route, which syncs in the same transaction.",
  "src/lib/sales/quoteTradePricing.ts":
    "Re-prices a quote for a new customer. Its one caller is the order route, which syncs in the same transaction.",
  "src/lib/sales/giftCardLines.ts": "Writes which card a line issued, not the line's money.",
  "src/pages/api/sales/orders/[id]/dispatch.ts":
    "Writes dispatch fields. A handover goes through markHandedOver, which syncs.",
  "src/pages/api/sales/pipeline/[id].ts":
    "Archives or restores a quote on the pipeline: no status, customer or line.",
  "src/pages/api/sales/pipeline/bulk-archive.ts":
    "Archives quotes on the pipeline: no status, customer or line.",
  "src/pages/api/sales/orders/[id]/salesperson.ts": "Writes who sold it, nothing else.",
  "src/pages/api/admin/sales/bulk-update-salesperson.ts": "Writes who sold it, nothing else.",
  "src/pages/api/reports/pipeline-reassign.ts": "Writes who sold it, nothing else.",
  "src/lib/salesPersonFkBackfill.ts": "Links orders to the staff who sold them, nothing else.",
  "src/lib/orderLineItemLinker.ts": "Links lines to their products, nothing else.",
  "src/lib/adapters/legacyPos/runners.ts":
    "Imports a source system's history. The backfill ledgers that history once, after the import (lib/customerLedgerBackfill.ts); an entry posted here first would make the backfill hand the customer back for review.",
  "prisma/seed/demo/salesOrders.ts":
    "The demo seed. Its ledgers are built last, by the backfill, from every order and payment it wrote (customerLedgers.ts).",
  "prisma/seed/demo/orderTools.ts":
    "The demo seed. Its ledgers are built last, by the backfill, from every order and payment it wrote (customerLedgers.ts).",
  "prisma/seed/demo/pipeline.ts":
    "The demo seed. Its ledgers are built last, by the backfill, from every order and payment it wrote (customerLedgers.ts).",
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "__tests__" || name === "node_modules" ? [] : sourceFiles(path);
    }
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** The file without its comment lines: an example in a comment is not a write or a call. */
function code(path: string): string {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
    .join("\n");
}

const found = ROOTS.flatMap((root) => sourceFiles(join(APP, root)))
  .filter((path) => WRITES.test(code(path)))
  .map((path) => relative(APP, path))
  .sort();

describe("every writer of an order or a line answers for the customer's account", () => {
  it("finds the writers at all", () => {
    expect(found.length).toBeGreaterThan(20);
  });

  it("lists every file that writes one", () => {
    expect(found.filter((file) => !(file in WRITERS))).toEqual([]);
  });

  it("lists no file that has stopped writing one", () => {
    expect(Object.keys(WRITERS).filter((file) => !found.includes(file))).toEqual([]);
  });

  it("is called by each file listed as calling it", () => {
    const silent = Object.entries(WRITERS)
      .filter(([, how]) => how === CALLS_IT)
      .filter(([file]) => !CALLS.test(code(join(APP, file))))
      .map(([file]) => file);
    expect(silent).toEqual([]);
  });

  it("is not called by a file listed as having no need to", () => {
    const calling = Object.entries(WRITERS)
      .filter(([, how]) => how !== CALLS_IT)
      .filter(([file]) => CALLS.test(code(join(APP, file))))
      .map(([file]) => file);
    expect(calling).toEqual([]);
  });

  it("gives a reason for each file that does not call it", () => {
    const bare = Object.entries(WRITERS)
      .filter(([, how]) => how !== CALLS_IT && how.trim().length < 20)
      .map(([file]) => file);
    expect(bare).toEqual([]);
  });
});
