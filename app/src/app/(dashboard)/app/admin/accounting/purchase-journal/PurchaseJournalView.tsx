"use client";

// /app/src/app/(dashboard)/app/admin/accounting/purchase-journal/PurchaseJournalView.tsx
//
// Two lists. Awaiting invoice: each delivery (RL) whose vendor invoice isn't
// entered, oldest first, with Enter invoice. Journal: the RLs whose invoices
// are dated in a range, one row per account as the vendor-bill file has them,
// with Post (locks them) and the file for the books, which carries posted
// journals only. Reads /api/accounting/purchase-journal; writes through
// /api/purchasing/receiving-logs/[id]/invoice and .../purchase-journal/post.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import axios from "axios";
import { toast } from "react-toastify";
import Modal from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { useMoneyFormatter } from "@/components/branding/BrandingProvider";
import { getErrorMessage } from "@/lib/toastError";
import type { ReceivingLogRow } from "@/lib/purchasing/purchaseJournalShared";

const INPUT = "w-full border border-brand-gray/30 rounded px-3 py-2 text-sm";
const TH = "p-2 border-b text-left font-semibold";
const TD = "p-2 border-b align-top";

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function firstOfMonth(): string {
  return `${today().slice(0, 8)}01`;
}

/** MM/DD/YYYY from a YYYY-MM-DD day, as the file writes it. */
function dayLabel(day: string | null): string {
  if (!day) return "—";
  const [y, m, d] = day.split("-");
  return `${m}/${d}/${y}`;
}

export function PurchaseJournalView({
  canEnterInvoice,
  canPost,
}: Readonly<{ canEnterInvoice: boolean; canPost: boolean }>) {
  const [view, setView] = useState<"awaiting" | "journal">("awaiting");
  const [entering, setEntering] = useState<ReceivingLogRow | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const reload = () => setReloadKey((k) => k + 1);

  return (
    <div className="py-2 font-serif text-brand-black">
      <h1 className="mb-2 text-2xl font-semibold text-brand-blue">Purchase Journal</h1>
      <p className="mb-4 max-w-3xl text-sm text-brand-gray">
        Each delivery is a receiving log (RL). Enter the vendor&apos;s invoice on it and its journal
        is written: each account group&apos;s goods to its inventory account, the invoice&apos;s
        freight to the freight account. A return to a vendor comes out negative. A journal can be
        corrected until it&apos;s posted.
      </p>
      <div className="mb-4 flex gap-2">
        <Button
          variant={view === "awaiting" ? "primary" : "outline"}
          onClick={() => setView("awaiting")}
        >
          Awaiting invoice
        </Button>
        <Button
          variant={view === "journal" ? "primary" : "outline"}
          onClick={() => setView("journal")}
        >
          Journal
        </Button>
      </div>
      {view === "awaiting" ? (
        <AwaitingList
          canEnterInvoice={canEnterInvoice}
          onEnter={setEntering}
          reloadKey={reloadKey}
        />
      ) : (
        <JournalList
          canEnterInvoice={canEnterInvoice}
          canPost={canPost}
          onEnter={setEntering}
          reloadKey={reloadKey}
          onPosted={reload}
        />
      )}
      {entering && (
        <InvoiceModal
          row={entering}
          onClose={() => setEntering(null)}
          onDone={() => {
            setEntering(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function AwaitingList({
  canEnterInvoice,
  onEnter,
  reloadKey,
}: Readonly<{
  canEnterInvoice: boolean;
  onEnter: (row: ReceivingLogRow) => void;
  reloadKey: number;
}>) {
  const money = useMoneyFormatter();
  const [rows, setRows] = useState<ReceivingLogRow[]>([]);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  // Set once the first answer is in, so an empty list isn't claimed before then.
  const [loaded, setLoaded] = useState(false);

  // A promise chain rather than an awaited call, so the effect sets no state
  // synchronously (react-hooks/set-state-in-effect).
  const load = useCallback(
    () =>
      axios
        .get("/api/accounting/purchase-journal", { params: { view: "awaiting", page, search } })
        .then((res) => {
          setRows(res.data.rows);
          setTotal(res.data.total);
          setPageSize(res.data.pageSize);
        })
        .catch((err: unknown) =>
          toast.error(getErrorMessage(err, "Couldn't load the deliveries awaiting an invoice.")),
        )
        .finally(() => setLoaded(true)),
    [page, search],
  );

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div>
      <div className="mb-3 max-w-sm">
        <input
          aria-label="Search by RL, PO, vendor or invoice"
          placeholder="Search by RL, PO, vendor or invoice"
          className={INPUT}
          value={search}
          onChange={(e) => {
            setPage(1);
            setSearch(e.target.value);
          }}
        />
      </div>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            <th className={TH}>RL #</th>
            <th className={TH}>Received</th>
            <th className={TH}>Vendor</th>
            <th className={TH}>PO #</th>
            <th className={TH}>Store</th>
            <th className={`${TH} text-right`}>Lines</th>
            <th className={`${TH} text-right`}>Goods</th>
            {canEnterInvoice && <th className={TH} />}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="odd:bg-white even:bg-brand-stripe">
              <td className={TD}>
                {r.number}
                {r.isReturn && <span className="ml-1 text-xs text-brand-gray">(return)</span>}
              </td>
              <td className={TD}>{new Date(r.receivedAt).toLocaleDateString()}</td>
              <td className={TD}>{r.vendorName}</td>
              <td className={TD}>
                <Link
                  href={`/app/purchasing/orders/${r.purchaseOrderId}`}
                  className="text-brand-blue hover:underline"
                >
                  {r.poNumber}
                </Link>
              </td>
              <td className={TD}>{r.storeName ?? "—"}</td>
              <td className={`${TD} text-right`}>{r.lineCount}</td>
              <td className={`${TD} text-right`}>{money(r.goods)}</td>
              {canEnterInvoice && (
                <td className={`${TD} text-right`}>
                  <Button variant="outline" onClick={() => onEnter(r)}>
                    Enter invoice
                  </Button>
                </td>
              )}
            </tr>
          ))}
          {loaded && rows.length === 0 && (
            <tr>
              <td className={TD} colSpan={canEnterInvoice ? 8 : 7}>
                Every delivery has its invoice entered.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {pages > 1 && (
        <div className="mt-3 flex items-center gap-3 text-sm">
          <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          <span>
            Page {page} of {pages}
          </span>
          <Button variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Next
          </Button>
        </div>
      )}
    </div>
  );
}

function JournalList({
  canEnterInvoice,
  canPost,
  onEnter,
  reloadKey,
  onPosted,
}: Readonly<{
  canEnterInvoice: boolean;
  canPost: boolean;
  onEnter: (row: ReceivingLogRow) => void;
  reloadKey: number;
  onPosted: () => void;
}>) {
  const money = useMoneyFormatter();
  const [from, setFrom] = useState(firstOfMonth);
  const [to, setTo] = useState(today);
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<ReceivingLogRow[]>([]);
  // Set once the first answer is in, so an empty list isn't claimed before then.
  const [loaded, setLoaded] = useState(false);
  const [posting, setPosting] = useState(false);
  const rangeOk = from !== "" && to !== "" && from <= to;

  // A promise chain rather than an awaited call, so the effect sets no state
  // synchronously (react-hooks/set-state-in-effect).
  const load = useCallback(
    () =>
      rangeOk
        ? axios
            .get("/api/accounting/purchase-journal", {
              params: { view: "journal", from, to, search },
            })
            .then((res) => setRows(res.data.rows))
            .catch((err: unknown) =>
              toast.error(getErrorMessage(err, "Couldn't load the purchase journal.")),
            )
            .finally(() => setLoaded(true))
        : Promise.resolve(),
    [from, to, search, rangeOk],
  );

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const drafts = rows.filter((r) => r.journal?.status === "DRAFT").length;
  const posted = rows.filter((r) => r.journal && r.journal.status !== "DRAFT").length;
  const total = rows.reduce(
    (sum, r) => sum + (r.journal?.lines ?? []).reduce((s, l) => s + l.amount, 0),
    0,
  );

  const post = async () => {
    setPosting(true);
    try {
      const res = await axios.post("/api/accounting/purchase-journal/post", { from, to });
      toast.success(`${res.data.posted} purchase journal(s) posted.`);
      onPosted();
    } catch (err) {
      toast.error(getErrorMessage(err, "Couldn't post the purchase journals."));
    } finally {
      setPosting(false);
    }
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <label className="text-sm">
          <span className="mb-1 block text-brand-gray">Invoices dated from</span>
          <input
            type="date"
            className={INPUT}
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-brand-gray">to</span>
          <input type="date" className={INPUT} value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label className="min-w-[16rem] text-sm">
          <span className="mb-1 block text-brand-gray">Search</span>
          <input
            className={INPUT}
            placeholder="RL, PO, vendor or invoice"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>
      {!rangeOk && <p className="mb-3 text-sm text-red-700">Pick a range, the first day first.</p>}
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            <th className={TH}>Vendor</th>
            <th className={TH}>Invoice date</th>
            <th className={TH}>Invoice / ref</th>
            <th className={TH}>RL #</th>
            <th className={TH}>Account</th>
            <th className={`${TH} text-right`}>Amount</th>
            <th className={TH}>Journal</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const lines = r.journal?.lines ?? [];
            const span = Math.max(1, lines.length);
            const head = (
              <>
                <td className={TD} rowSpan={span}>
                  {r.vendorName}
                </td>
                <td className={TD} rowSpan={span}>
                  {dayLabel(r.invoiceDate)}
                </td>
                <td className={TD} rowSpan={span}>
                  {r.invoiceReference}
                </td>
                <td className={TD} rowSpan={span}>
                  {r.number}
                </td>
              </>
            );
            const status = (
              <td className={TD} rowSpan={span}>
                {r.journal ? r.journal.status.toLowerCase() : "nothing to book"}
                {canEnterInvoice &&
                  r.journal?.status !== "POSTED" &&
                  r.journal?.status !== "EXPORTED" && (
                    <button
                      type="button"
                      className="ml-2 text-brand-blue hover:underline"
                      onClick={() => onEnter(r)}
                    >
                      Correct
                    </button>
                  )}
              </td>
            );
            if (lines.length === 0) {
              return (
                <tr key={r.id} className="odd:bg-white even:bg-brand-stripe">
                  {head}
                  <td className={TD}>—</td>
                  <td className={`${TD} text-right`}>{money(0)}</td>
                  {status}
                </tr>
              );
            }
            return lines.map((l, i) => (
              <tr key={`${r.id}-${l.accountCode}`} className="odd:bg-white even:bg-brand-stripe">
                {i === 0 && head}
                <td className={TD}>
                  {l.accountCode} <span className="text-brand-gray">{l.memo}</span>
                </td>
                <td className={`${TD} text-right`}>{money(l.amount)}</td>
                {i === 0 && status}
              </tr>
            ));
          })}
          {loaded && rows.length === 0 && (
            <tr>
              <td className={TD} colSpan={7}>
                No invoices are dated in this range.
              </td>
            </tr>
          )}
        </tbody>
        {rows.length > 0 && (
          <tfoot>
            <tr>
              <td className={`${TD} font-semibold`} colSpan={5}>
                {rows.length} delivery(ies)
              </td>
              <td className={`${TD} text-right font-semibold`}>{money(total)}</td>
              <td className={TD} />
            </tr>
          </tfoot>
        )}
      </table>
      <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
        {canPost && drafts > 0 && (
          <Button onClick={post} disabled={posting || !rangeOk}>
            {posting ? "Posting..." : `Post ${drafts} draft(s)`}
          </Button>
        )}
        {rangeOk && posted > 0 && (
          <a
            className="text-brand-blue hover:underline"
            href={`/api/accounting/purchase-journal/export?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`}
          >
            Download the file for the books ({posted} posted)
          </a>
        )}
        {drafts > 0 && (
          <span className="text-brand-gray">
            {drafts} draft(s) in this range stay out of the file until they&apos;re posted.
          </span>
        )}
      </div>
    </div>
  );
}

function InvoiceModal({
  row,
  onClose,
  onDone,
}: Readonly<{ row: ReceivingLogRow; onClose: () => void; onDone: () => void }>) {
  const money = useMoneyFormatter();
  const [reference, setReference] = useState(row.invoiceReference ?? "");
  const [date, setDate] = useState(row.invoiceDate ?? today());
  const [freight, setFreight] = useState(row.freight ? String(Math.abs(row.freight)) : "");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      await axios.put(`/api/purchasing/receiving-logs/${row.id}/invoice`, {
        invoiceReference: reference,
        invoiceDate: date,
        freight: freight.trim() === "" ? 0 : freight,
      });
      toast.success(`${row.number}'s invoice is entered and its journal written.`);
      onDone();
    } catch (err) {
      toast.error(getErrorMessage(err, "Couldn't enter the invoice."));
      setSaving(false);
    }
  };

  return (
    <Modal
      title={`${row.isReturn ? "Credit" : "Invoice"} for ${row.number}`}
      onClose={onClose}
      onSave={save}
      saving={saving}
      saveLabel="Save"
    >
      <div className="space-y-3 text-left text-sm">
        <p>
          {row.vendorName}, {row.poNumber}: {row.lineCount} line(s), goods {money(row.goods)}.
        </p>
        <label className="block">
          <span className="mb-1 block text-brand-gray">
            {row.isReturn ? "Credit memo" : "Invoice"} number, or a reference such as how it was
            paid
          </span>
          <input
            className={INPUT}
            maxLength={60}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
          />
        </label>
        <label className="block max-w-[12rem]">
          <span className="mb-1 block text-brand-gray">Date on it</span>
          <input
            type="date"
            className={INPUT}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <label className="block max-w-[12rem]">
          <span className="mb-1 block text-brand-gray">Freight on it</span>
          <input
            type="number"
            min="0"
            step="0.01"
            className={INPUT}
            value={freight}
            onChange={(e) => setFreight(e.target.value)}
          />
        </label>
        <p className="text-brand-gray">
          Freight goes to your freight account and doesn&apos;t change what the goods cost. A charge
          on the PO is what lands on the goods.
        </p>
      </div>
    </Modal>
  );
}
