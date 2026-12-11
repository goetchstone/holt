"use client";

// /app/src/app/(dashboard)/app/purchasing/orders/[id]/PurchaseOrderDetailView.tsx
//
// Purchase Order detail. App Router port; reads the shared
// /api/purchasing/orders/[id] REST endpoint (GET + PUT), which stays REST.
// Chrome from the (dashboard) layout. The id arrives as a prop from the server
// page (params awaited there).
//
// GAP-01: Print opens the PO's PDF; a holder of "Write purchase orders" can
// also email it to the vendor, edit it until anything is received, and
// duplicate it as a new draft.

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import axios from "axios";
import { Button } from "@/components/ui/button";
import { toast } from "react-toastify";
import Link from "next/link";
import { format } from "date-fns";
import { useMoneyFormatter } from "@/components/branding/BrandingProvider";
import { CostHiddenNote } from "@/components/ui/CostHiddenNote";
import Modal from "@/components/ui/Modal";
import { getErrorMessage } from "@/lib/toastError";
import type { LandedCostSplit } from "@/lib/purchasing/landedCostShared";
import { LandedChargesPanel, TakeBackModal, type PoCharge } from "./LandedCharges";
import { EdiPanel } from "./EdiPanel";
import { ReturnToVendorModal } from "./ReturnToVendor";

interface ReceivingDetail {
  id: number;
  quantityReceived: number;
  receivedDate: string;
  destinationLocation?: string;
  /** The delivery it came in with, and that delivery's invoice; null on an imported receipt. */
  rlNumber: string | null;
  invoiceReference: string | null;
  // Cost fields are present only for a viewer holding "View cost".
  lineCost?: number | null;
  landedUnitCost?: number | null;
  externalPorNo?: string;
  /** Written by the POS import: corrected by a count, not taken back here. */
  imported: boolean;
}

interface LineItem {
  id: number;
  partNo?: string;
  productName?: string;
  productNumber?: string;
  orderedQuantity: number;
  unitCost?: number;
  lineTotal?: number;
  /** Unit cost plus its share of the landed charges (GAP-02). */
  landedUnitCost?: number | null;
  totalReceived: number;
  salesOrderNo: string | null;
  selectedGrade?: string;
  selectedFinish?: string;
  receivingRecords: ReceivingDetail[];
}

interface SalesOrderRef {
  id: number;
  orderno: string;
  customerName: string | null;
}

interface PODetails {
  id: number;
  poNumber: string;
  vendor: { id: number; name: string };
  vendorEmail: string | null;
  shipTo: { id: number; name: string } | null;
  /** Drop ship (GAP-20): the customer, when the vendor delivers to them. */
  dropShipTo: string | null;
  isReturn: boolean;
  /** Why the lines can't be changed, or null when they can. */
  editProblem: string | null;
  salesOrder: SalesOrderRef | null;
  orderDate: string;
  expectedDelivery?: string;
  estimatedShipDate?: string;
  vendorAckNumber?: string;
  vendorAckDate?: string;
  status: string;
  notes?: string;
  costVisible: boolean;
  /** The split a new landed charge starts at (Settings > Landed cost). */
  defaultSplit: LandedCostSplit;
  /** Present only for a viewer holding "View cost". */
  charges?: PoCharge[];
  created: string;
  updated?: string;
  lineItems: LineItem[];
}

const STATUS_STYLES: Record<string, string> = {
  DRAFT: "bg-brand-gray/20 text-brand-gray",
  SUBMITTED: "bg-blue-100 text-blue-800",
  CONFIRMED: "bg-yellow-100 text-yellow-800",
  RECEIVED_PARTIAL: "bg-orange-100 text-orange-800",
  RECEIVED_FULL: "bg-green-100 text-green-800",
  SHORT_CLOSED: "bg-purple-100 text-purple-800",
  CANCELLED: "bg-red-100 text-red-800",
};

const STATUS_LABELS: Record<string, string> = {
  DRAFT: "Draft",
  SUBMITTED: "Submitted",
  CONFIRMED: "Confirmed",
  RECEIVED_PARTIAL: "Partially Received",
  RECEIVED_FULL: "Fully Received",
  SHORT_CLOSED: "Short Closed",
  CANCELLED: "Cancelled",
};

function EmailPoModal({
  po,
  onClose,
  onSent,
}: {
  po: PODetails;
  onClose: () => void;
  onSent: () => void;
}) {
  const [to, setTo] = useState(po.vendorEmail ?? "");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);

  const send = async () => {
    setSending(true);
    try {
      await axios.post(`/api/purchasing/orders/${po.id}/email`, { to, message: message || null });
      toast.success(`${po.poNumber} sent to ${to}.`);
      onSent();
    } catch (err) {
      toast.error(getErrorMessage(err, "Couldn't send the purchase order."));
      setSending(false);
    }
  };

  return (
    <Modal
      title={`Email ${po.poNumber} to ${po.vendor.name}`}
      onClose={onClose}
      onSave={send}
      saving={sending}
      saveLabel="Send"
      savingLabel="Sending..."
    >
      <div className="space-y-3 text-sm">
        <div>
          <label className="block text-brand-gray mb-1" htmlFor="po-email-to">
            To
          </label>
          <input
            id="po-email-to"
            type="email"
            className="w-full border border-brand-gray/30 rounded px-3 py-2"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            placeholder="orders@vendor.example"
          />
          {!po.vendorEmail && (
            <p className="text-xs text-brand-gray mt-1">
              No email is recorded for this vendor; it can be added on the vendor screen.
            </p>
          )}
        </div>
        <div>
          <label className="block text-brand-gray mb-1" htmlFor="po-email-message">
            Message (optional)
          </label>
          <textarea
            id="po-email-message"
            rows={3}
            maxLength={2000}
            className="w-full border border-brand-gray/30 rounded px-3 py-2"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
        </div>
        <p className="text-xs text-brand-gray">
          The PO goes as a PDF attachment.
          {po.status === "DRAFT" && " Sending a draft marks it Submitted."}
        </p>
      </div>
    </Modal>
  );
}

export function PurchaseOrderDetailView({
  id,
  canWrite = false,
  canAcknowledge = false,
  canAdjust = false,
}: {
  id: string;
  canWrite?: boolean;
  /** May record a vendor's acknowledgment, so may read a vendor's EDI file in. */
  canAcknowledge?: boolean;
  /** Holds "Adjust inventory": may take a receipt back (GAP-02). */
  canAdjust?: boolean;
}) {
  const router = useRouter();
  const formatCurrency = useMoneyFormatter();
  const [takingBack, setTakingBack] = useState<
    (ReceivingDetail & { partNo?: string; productName?: string }) | null
  >(null);
  const [emailing, setEmailing] = useState(false);
  const [returning, setReturning] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [po, setPo] = useState<PODetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [transitioning, setTransitioning] = useState(false);

  // Local state for acknowledgement fields
  const [ackNumber, setAckNumber] = useState("");
  const [ackDate, setAckDate] = useState("");
  const [shipDate, setShipDate] = useState("");
  const [deliveryDate, setDeliveryDate] = useState("");

  // `quietly` re-reads behind the page that is up (after an EDI file changed
  // the PO), so the panel that asked keeps what it is showing.
  const fetchPO = useCallback(
    async (quietly = false) => {
      if (!id) return;
      if (!quietly) setLoading(true);
      try {
        const res = await axios.get(`/api/purchasing/orders/${encodeURIComponent(String(id))}`);
        const data = res.data as PODetails;
        setPo(data);
        setAckNumber(data.vendorAckNumber || "");
        setAckDate(data.vendorAckDate ? data.vendorAckDate.slice(0, 10) : "");
        setShipDate(data.estimatedShipDate ? data.estimatedShipDate.slice(0, 10) : "");
        setDeliveryDate(data.expectedDelivery ? data.expectedDelivery.slice(0, 10) : "");
      } catch {
        toast.error("Failed to load purchase order.");
      } finally {
        setLoading(false);
      }
    },
    [id],
  );

  useEffect(() => {
    fetchPO();
  }, [fetchPO]);

  const saveField = async (field: string, value: string) => {
    if (!po) return;
    setSaving(true);
    try {
      await axios.put(`/api/purchasing/orders/${po.id}`, { [field]: value || null });
    } catch {
      toast.error("Failed to save.");
    } finally {
      setSaving(false);
    }
  };

  const handleStatusTransition = async (newStatus: string) => {
    if (!po) return;

    if (newStatus === "CONFIRMED" && !ackNumber) {
      toast.error("Vendor acknowledgement number is required to confirm.");
      return;
    }

    setTransitioning(true);
    try {
      await axios.put(`/api/purchasing/orders/${po.id}`, {
        status: newStatus,
        vendorAckNumber: ackNumber || undefined,
      });
      toast.success(`Status updated to ${STATUS_LABELS[newStatus] || newStatus}.`);
      fetchPO();
    } catch (err: unknown) {
      const msg = axios.isAxiosError(err) ? err.response?.data?.error : "Failed to update status.";
      toast.error(msg || "Failed to update status.");
    } finally {
      setTransitioning(false);
    }
  };

  const duplicate = async () => {
    if (!po) return;
    setDuplicating(true);
    try {
      const res = await axios.post(`/api/purchasing/orders/${po.id}/duplicate`);
      const skipped: string[] = res.data.skipped ?? [];
      toast.success(`${res.data.poNumber} created as a draft.`);
      if (skipped.length > 0) toast.info(`Left off: ${skipped.join("; ")}`);
      router.push(`/app/purchasing/orders/${res.data.id}`);
    } catch (err) {
      toast.error(getErrorMessage(err, "Couldn't duplicate the purchase order."));
      setDuplicating(false);
    }
  };

  if (loading) {
    return <p>Loading purchase order...</p>;
  }

  if (!po) {
    return <p>Purchase order not found.</p>;
  }

  const showCost = po.costVisible === true;
  // A return to the vendor is a negative PO: its goods and money went the other way.
  const sign = po.isReturn ? -1 : 1;
  const totalCost = sign * po.lineItems.reduce((sum, item) => sum + (item.lineTotal ?? 0), 0);
  const totalOrdered = po.lineItems.reduce((sum, item) => sum + item.orderedQuantity, 0);
  const totalReceived = po.lineItems.reduce((sum, item) => sum + item.totalReceived, 0);

  const allReceivingRecords = po.lineItems.flatMap((item) =>
    item.receivingRecords.map((r) => ({
      ...r,
      partNo: item.partNo,
      productName: item.productName,
    })),
  );

  function lineStatus(item: LineItem): { label: string; style: string } {
    // A 0-qty line came across from the POS as an effectively-cancelled
    // line. Mark it "N/A" so it doesn't read as blocking receipt. GitHub #113.
    if (item.orderedQuantity <= 0) {
      return { label: "N/A", style: "bg-brand-gray/10 text-brand-gray italic" };
    }
    if (item.totalReceived >= item.orderedQuantity) {
      return { label: "Received", style: "bg-green-100 text-green-800" };
    }
    if (item.totalReceived > 0) {
      return { label: "Partial", style: "bg-orange-100 text-orange-800" };
    }
    return { label: "Pending", style: "bg-brand-gray/20 text-brand-gray" };
  }

  const canSubmit = po.status === "DRAFT";
  const canConfirm = po.status === "SUBMITTED";
  const isEditable = !["RECEIVED_FULL", "SHORT_CLOSED", "CANCELLED"].includes(po.status);

  return (
    <div className="max-w-4xl mx-auto mt-8 font-serif">
      {/* Header */}
      <div className="flex justify-between items-start mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-brand-blue">PO {po.poNumber}</h1>
          <p className="text-sm text-brand-gray mt-1">
            {po.vendor.name} -- Ordered {format(new Date(po.orderDate), "PPP")}
          </p>
          <span
            className={`inline-block mt-2 text-xs px-2 py-0.5 rounded ${STATUS_STYLES[po.status] || ""}`}
          >
            {STATUS_LABELS[po.status] || po.status}
          </span>
          {po.salesOrder && (
            <p className="text-sm mt-2">
              <span className="text-brand-gray">Sales Order: </span>
              <Link
                href={`/app/sales/orders/${po.salesOrder.id}`}
                className="text-brand-blue hover:underline font-medium"
              >
                {po.salesOrder.orderno}
              </Link>
              {po.salesOrder.customerName && (
                <span className="text-brand-gray ml-2">({po.salesOrder.customerName})</span>
              )}
            </p>
          )}
        </div>
        <div className="flex gap-2">
          {canSubmit && (
            <Button onClick={() => handleStatusTransition("SUBMITTED")} disabled={transitioning}>
              {transitioning ? "Updating..." : "Submit to Vendor"}
            </Button>
          )}
          {canConfirm && (
            <Button onClick={() => handleStatusTransition("CONFIRMED")} disabled={transitioning}>
              {transitioning ? "Updating..." : "Mark Acknowledged"}
            </Button>
          )}
          {po.status === "RECEIVED_PARTIAL" && (
            <Button
              variant="outline"
              onClick={() => {
                if (
                  confirm(
                    "Short close this PO? This marks it as complete even though not all items were received. This cannot be undone.",
                  )
                ) {
                  handleStatusTransition("SHORT_CLOSED");
                }
              }}
              disabled={transitioning}
            >
              Short Close
            </Button>
          )}
          {po.status !== "CANCELLED" &&
            po.status !== "RECEIVED_FULL" &&
            po.status !== "SHORT_CLOSED" && (
              <Link href={`/app/purchasing/orders/${po.id}/receive`}>
                <Button variant="secondary">Receive Shipment</Button>
              </Link>
            )}
          <Link href="/app/purchasing/orders">
            <Button variant="secondary">Back to Purchase Orders</Button>
          </Link>
        </div>
      </div>

      {/* The PO as a document, and the writer's tools (GAP-01) */}
      <div className="flex flex-wrap gap-2 mb-6">
        <a href={`/api/purchasing/orders/${po.id}/pdf`} target="_blank" rel="noopener noreferrer">
          <Button variant="secondary">Print PDF</Button>
        </a>
        {canWrite && po.status !== "CANCELLED" && (
          <Button variant="secondary" onClick={() => setEmailing(true)}>
            Email to vendor
          </Button>
        )}
        {canWrite && !po.editProblem && (
          <Link href={`/app/purchasing/orders/${po.id}/edit`}>
            <Button variant="secondary">Edit</Button>
          </Link>
        )}
        {canWrite && !po.isReturn && (
          <Button variant="secondary" onClick={duplicate} disabled={duplicating}>
            {duplicating ? "Duplicating..." : "Duplicate"}
          </Button>
        )}
        {canWrite &&
          !po.isReturn &&
          !po.dropShipTo &&
          po.lineItems.some((l) => l.totalReceived > 0) && (
            <Button variant="secondary" onClick={() => setReturning(true)}>
              Return to vendor
            </Button>
          )}
      </div>

      {/* The PO as an EDI file, and the vendor's files about it (docs/domains/edi.md) */}
      <EdiPanel
        poId={po.id}
        canWrite={canWrite}
        canAcknowledge={canAcknowledge}
        sendable={po.status !== "CANCELLED" && !po.isReturn}
        onApplied={() => void fetchPO(true)}
      />
      {emailing && (
        <EmailPoModal
          po={po}
          onClose={() => setEmailing(false)}
          onSent={() => {
            setEmailing(false);
            fetchPO();
          }}
        />
      )}

      {/* Summary */}
      <div className="bg-white p-6 rounded-lg shadow-md mb-6">
        <h2 className="text-xl font-semibold mb-3">Summary</h2>
        <div className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <p>
              <strong>Vendor:</strong> {po.vendor.name}
            </p>
            <p>
              <strong>Order Date:</strong> {format(new Date(po.orderDate), "PPP")}
            </p>
            {po.shipTo && (
              <p>
                <strong>Ship To:</strong> {po.shipTo.name}
              </p>
            )}
            {po.dropShipTo && (
              <p>
                <strong>Drop ship to:</strong> {po.dropShipTo}
              </p>
            )}
            {po.notes && (
              <p>
                <strong>Notes:</strong> {po.notes}
              </p>
            )}
          </div>
          <div>
            {showCost && (
              <p>
                <strong>Total Cost:</strong> {formatCurrency(totalCost)}
              </p>
            )}
            <p>
              <strong>Line Items:</strong> {po.lineItems.length}
            </p>
            <p>
              <strong>Units Ordered:</strong> {sign * totalOrdered}
            </p>
            <p>
              <strong>{po.isReturn ? "Units sent back" : "Units Received"}:</strong>{" "}
              {sign * totalReceived} / {sign * totalOrdered}
            </p>
          </div>
        </div>
      </div>

      {/* Acknowledgement */}
      <div className="bg-white p-6 rounded-lg shadow-md mb-6">
        <h2 className="text-xl font-semibold mb-3">Acknowledgement</h2>
        <div className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <label className="block text-brand-gray mb-1" htmlFor="ack-number">
              Vendor Ack #
            </label>
            <input
              id="ack-number"
              type="text"
              className="w-full border border-brand-gray/30 rounded px-3 py-2 text-sm disabled:bg-brand-linen"
              value={ackNumber}
              onChange={(e) => setAckNumber(e.target.value)}
              onBlur={() => saveField("vendorAckNumber", ackNumber)}
              disabled={!isEditable || saving}
              placeholder="Enter vendor ack number"
            />
          </div>
          <div>
            <label className="block text-brand-gray mb-1" htmlFor="ack-date">
              Ack Date
            </label>
            <input
              id="ack-date"
              type="date"
              className="w-full border border-brand-gray/30 rounded px-3 py-2 text-sm disabled:bg-brand-linen"
              value={ackDate}
              onChange={(e) => {
                setAckDate(e.target.value);
                saveField("vendorAckDate", e.target.value);
              }}
              disabled={!isEditable || saving}
            />
          </div>
          <div>
            <label className="block text-brand-gray mb-1" htmlFor="ship-date">
              Estimated Ship Date
            </label>
            <input
              id="ship-date"
              type="date"
              className="w-full border border-brand-gray/30 rounded px-3 py-2 text-sm disabled:bg-brand-linen"
              value={shipDate}
              onChange={(e) => {
                setShipDate(e.target.value);
                saveField("estimatedShipDate", e.target.value);
              }}
              disabled={!isEditable || saving}
            />
          </div>
          <div>
            <label className="block text-brand-gray mb-1" htmlFor="delivery-date">
              Expected Delivery
            </label>
            <input
              id="delivery-date"
              type="date"
              className="w-full border border-brand-gray/30 rounded px-3 py-2 text-sm disabled:bg-brand-linen"
              value={deliveryDate}
              onChange={(e) => {
                setDeliveryDate(e.target.value);
                saveField("expectedDelivery", e.target.value);
              }}
              disabled={!isEditable || saving}
            />
          </div>
        </div>
      </div>

      {/* Line Items */}
      <div className="bg-white p-6 rounded-lg shadow-md mb-6">
        <h2 className="text-xl font-semibold mb-3">Line Items</h2>
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm whitespace-nowrap">
            <thead className="bg-brand-linen text-brand-black">
              <tr>
                <th className="p-2 border-b">Part #</th>
                <th className="p-2 border-b">Product</th>
                <th className="p-2 border-b">Qty</th>
                {showCost && (
                  <>
                    <th className="p-2 border-b">Unit Cost</th>
                    <th className="p-2 border-b">Total</th>
                    <th className="p-2 border-b">Landed</th>
                  </>
                )}
                <th className="p-2 border-b">Received</th>
                <th className="p-2 border-b">Status</th>
              </tr>
            </thead>
            <tbody>
              {po.lineItems.map((item) => {
                const status = lineStatus(item);
                return (
                  <tr key={item.id} className="odd:bg-white even:bg-brand-stripe">
                    <td className="p-2 border-b">{item.partNo || item.productNumber || "--"}</td>
                    <td className="p-2 border-b max-w-[200px] truncate">
                      {item.productName || "--"}
                      {item.selectedGrade && (
                        <span className="text-xs text-brand-gray ml-1">({item.selectedGrade})</span>
                      )}
                      {item.salesOrderNo && (
                        <span className="text-xs text-brand-blue ml-2">
                          SO: {item.salesOrderNo}
                        </span>
                      )}
                    </td>
                    <td className="p-2 border-b">{sign * item.orderedQuantity}</td>
                    {showCost && (
                      <>
                        <td className="p-2 border-b">{formatCurrency(item.unitCost ?? 0)}</td>
                        <td className="p-2 border-b">
                          {formatCurrency(sign * (item.lineTotal ?? 0))}
                        </td>
                        <td className="p-2 border-b">
                          {item.landedUnitCost != null ? formatCurrency(item.landedUnitCost) : "--"}
                        </td>
                      </>
                    )}
                    <td className="p-2 border-b">
                      {sign * item.totalReceived} / {sign * item.orderedQuantity}
                    </td>
                    <td className="p-2 border-b">
                      <span className={`text-xs px-2 py-0.5 rounded ${status.style}`}>
                        {status.label}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!showCost && <CostHiddenNote className="mt-2" />}
      </div>

      {showCost && po.charges && (
        <LandedChargesPanel
          poId={po.id}
          charges={po.charges}
          defaultSplit={po.defaultSplit}
          canWrite={canWrite}
          open={po.status !== "CANCELLED" && !po.isReturn}
          onChanged={fetchPO}
        />
      )}

      {/* Receiving Records */}
      {allReceivingRecords.length > 0 && (
        <div className="bg-white p-6 rounded-lg shadow-md mb-6">
          <h2 className="text-xl font-semibold mb-3">Receiving Records</h2>
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm whitespace-nowrap">
              <thead className="bg-brand-linen text-brand-black">
                <tr>
                  <th className="p-2 border-b">Date</th>
                  <th className="p-2 border-b">POR #</th>
                  <th className="p-2 border-b">Part #</th>
                  <th className="p-2 border-b">Qty</th>
                  {showCost && <th className="p-2 border-b">Cost</th>}
                  {showCost && <th className="p-2 border-b">Landed unit</th>}
                  <th className="p-2 border-b">Destination</th>
                  <th className="p-2 border-b">RL #</th>
                  <th className="p-2 border-b">Invoice</th>
                  {canAdjust && <th className="p-2 border-b" />}
                </tr>
              </thead>
              <tbody>
                {allReceivingRecords.map((r) => (
                  <tr key={r.id} className="odd:bg-white even:bg-brand-stripe">
                    <td className="p-2 border-b">
                      {r.receivedDate ? format(new Date(r.receivedDate), "PPP") : "--"}
                    </td>
                    <td className="p-2 border-b">{r.externalPorNo || "--"}</td>
                    <td className="p-2 border-b">{r.partNo || "--"}</td>
                    <td className="p-2 border-b">{sign * r.quantityReceived}</td>
                    {showCost && (
                      <td className="p-2 border-b">
                        {r.lineCost != null ? formatCurrency(r.lineCost) : "--"}
                      </td>
                    )}
                    {showCost && (
                      <td className="p-2 border-b">
                        {r.landedUnitCost != null ? formatCurrency(r.landedUnitCost) : "--"}
                      </td>
                    )}
                    <td className="p-2 border-b">{r.destinationLocation || "--"}</td>
                    <td className="p-2 border-b">{r.rlNumber || "--"}</td>
                    <td className="p-2 border-b">{r.invoiceReference || "--"}</td>
                    {canAdjust && (
                      <td className="p-2 border-b">
                        {!r.imported && (
                          <button
                            type="button"
                            className="text-sm text-brand-blue hover:underline"
                            onClick={() => setTakingBack(r)}
                          >
                            Take back
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {returning && (
        <ReturnToVendorModal
          poId={po.id}
          vendorName={po.vendor.name}
          defaultStoreId={po.shipTo?.id ?? null}
          lines={po.lineItems
            .filter((l) => l.totalReceived > 0)
            .map((l) => ({
              id: l.id,
              label: l.productName || l.partNo || `Line ${l.id}`,
              totalReceived: l.totalReceived,
            }))}
          onClose={() => setReturning(false)}
          onDone={(returnPoId, message) => {
            setReturning(false);
            toast.success(message);
            router.push(`/app/purchasing/orders/${returnPoId}`);
          }}
        />
      )}

      {takingBack && (
        <TakeBackModal
          receipt={takingBack}
          onClose={() => setTakingBack(null)}
          onDone={() => {
            setTakingBack(null);
            fetchPO();
          }}
        />
      )}

      {/* Audit */}
      <div className="text-xs text-brand-gray mb-8">
        Created: {po.created ? format(new Date(po.created), "PPP") : "N/A"}
        {po.updated && <> | Updated: {format(new Date(po.updated), "PPP")}</>}
      </div>
    </div>
  );
}
