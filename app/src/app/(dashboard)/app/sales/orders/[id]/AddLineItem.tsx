"use client";

// The order screen's Add Item: one catalog product onto this quote or order
// through POST /api/sales/orders/[id]/line-items, which taxes, costs and judges
// it (lib/sales/addLineShared.ts). An exchange quote gets its lines here.

import { useState } from "react";
import axios from "axios";
import { toast } from "react-toastify";
import { Button } from "@/components/ui/button";
import { RetailPriceTag } from "@/components/sales/RetailPriceTag";
import { useDiscountApproval } from "@/components/sales/useDiscountApproval";
import { useProductSearch, type ProductSearchResult } from "@/hooks/useProductSearch";
import { catalogRetailPrice, catalogSale, noRetailPriceMessage } from "@/lib/pos/cartPricing";
import { type CustomerTradeTier, tradeLabel } from "@/lib/pricing/tradeTier";
import {
  LINE_FULFILLMENT_LABELS,
  LINE_SOURCE_LABELS,
  type LineFulfillment,
  type LineSource,
  type NewOrderLine,
  addLineBody,
  newOrderLine,
  newOrderLineProblem,
} from "@/lib/sales/addLineShared";
import { getErrorMessage } from "@/lib/toastError";

const selectClass = "rounded border border-brand-gray/30 bg-white px-2 py-1 text-sm";

export function AddLineItem({
  orderId,
  tradeTier,
  formatCurrency,
  onAdded,
  onClose,
}: Readonly<{
  orderId: number;
  /** The order's customer's tier, which prices the line as the route will judge it. */
  tradeTier: CustomerTradeTier | null;
  formatCurrency: (n: number) => string;
  onAdded: () => void;
  onClose: () => void;
}>) {
  const { query, setQuery, results, status, clear } = useProductSearch();
  const [picked, setPicked] = useState<{ product: ProductSearchResult; line: NewOrderLine } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const { send: sendWithApproval, modal: approvalModal } = useDiscountApproval();

  const pick = (product: ProductSearchResult) => {
    const line = newOrderLine(product, tradeTier);
    if (!line) {
      toast.error(noRetailPriceMessage(product));
      return;
    }
    setPicked({ product, line });
    clear();
  };

  const update = (changes: Partial<NewOrderLine>) =>
    setPicked((p) => (p ? { ...p, line: { ...p.line, ...changes } } : p));

  const add = async () => {
    if (!picked) return;
    const { line } = picked;
    const problem = newOrderLineProblem(line);
    if (problem) {
      toast.error(problem);
      return;
    }
    setSaving(true);
    try {
      // Below what this person may give, it asks for a manager's PIN and sends again.
      const res = await sendWithApproval((discountApproval) =>
        axios.post(
          `/api/sales/orders/${encodeURIComponent(String(orderId))}/line-items`,
          addLineBody(line, discountApproval),
        ),
      );
      if (!res) return;
      toast.success(`${line.productName} added.`);
      onAdded();
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to add line item"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mb-3 space-y-2 rounded border border-brand-gray/20 bg-brand-linen p-3">
      {approvalModal}
      {picked ? (
        <>
          <div className="flex items-start justify-between">
            <div className="min-w-0">
              <p className="font-medium text-brand-black">{picked.line.productName}</p>
              <p className="text-xs text-brand-gray">
                {picked.product.productNumber}
                {picked.product.vendorName && <span> -- {picked.product.vendorName}</span>}
              </p>
            </div>
            <RetailPriceTag
              price={catalogRetailPrice(picked.product)}
              sale={catalogSale(picked.product)}
              fmt={formatCurrency}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <select
              aria-label="Floor stock or special order"
              value={picked.line.source}
              onChange={(e) => update({ source: e.target.value as LineSource })}
              className={selectClass}
            >
              {Object.entries(LINE_SOURCE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <select
              aria-label="How it reaches the customer"
              value={picked.line.fulfillment}
              onChange={(e) => update({ fulfillment: e.target.value as LineFulfillment })}
              className={selectClass}
            >
              {Object.entries(LINE_FULFILLMENT_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-1 text-brand-gray">
              Qty
              <input
                type="number"
                min="1"
                value={picked.line.quantity}
                onChange={(e) => update({ quantity: Number.parseInt(e.target.value) || 1 })}
                className="w-16 rounded border border-brand-gray/30 px-1 py-1 text-center"
              />
            </label>
            <label className="flex items-center gap-1 text-brand-gray">
              Price
              <input
                type="number"
                step="0.01"
                min="0"
                value={picked.line.price}
                // A typed price is the salesperson's: the tier no longer moves it.
                onChange={(e) =>
                  update({
                    price: Number.parseFloat(e.target.value) || 0,
                    priceTyped: true,
                    tradePercent: null,
                  })
                }
                className="w-24 rounded border border-brand-gray/30 px-1 py-1 text-right"
              />
            </label>
            {picked.line.tradePercent !== null && (
              <span
                className="text-xs text-brand-gold"
                title={`Retail ${formatCurrency(picked.line.retail)} each`}
              >
                {tradeLabel(picked.line.tradePercent)}
              </span>
            )}
            <span className="ml-auto font-medium text-brand-black">
              {formatCurrency(picked.line.price * picked.line.quantity)}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <Button size="sm" onClick={add} disabled={saving}>
              {saving ? "Adding..." : "Add"}
            </Button>
            <button
              type="button"
              onClick={() => setPicked(null)}
              className="text-xs text-brand-gray underline"
            >
              Choose another
            </button>
            <button type="button" onClick={onClose} className="text-xs text-brand-gray underline">
              Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="relative">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search products by name, part number, or barcode..."
              aria-label="Search products to add"
              autoComplete="off"
              className="w-full rounded border border-brand-gray/30 bg-white px-3 py-2 text-sm focus:border-brand-blue focus:outline-none"
            />
            {/* Results only once a search for exactly this text has come back. */}
            {status !== "idle" && (
              <div className="absolute left-0 right-0 top-full z-10 mt-1 max-h-80 overflow-y-auto rounded border border-brand-gray/20 bg-white shadow-lg">
                {status === "searching" && (
                  <p className="px-3 py-2 text-sm text-brand-gray">Searching...</p>
                )}
                {status === "done" && results.length === 0 && (
                  <p className="px-3 py-2 text-sm text-brand-gray">No matching products.</p>
                )}
                {status === "done" &&
                  results.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => pick(p)}
                      className="w-full border-b border-brand-gray/10 px-3 py-2.5 text-left text-sm last:border-0 hover:bg-brand-linen"
                    >
                      <div className="flex items-start justify-between">
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-brand-black">{p.name}</p>
                          <p className="text-xs text-brand-gray">
                            {p.productNumber}
                            {p.vendorName && <span> -- {p.vendorName}</span>}
                          </p>
                        </div>
                        <RetailPriceTag
                          price={catalogRetailPrice(p)}
                          sale={catalogSale(p)}
                          fmt={formatCurrency}
                        />
                      </div>
                    </button>
                  ))}
              </div>
            )}
          </div>
          <button type="button" onClick={onClose} className="text-xs text-brand-gray underline">
            Cancel
          </button>
        </>
      )}
    </div>
  );
}
