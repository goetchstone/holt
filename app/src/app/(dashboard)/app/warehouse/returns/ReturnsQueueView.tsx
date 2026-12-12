"use client";

// /app/src/app/(dashboard)/app/warehouse/returns/ReturnsQueueView.tsx
//
// The warehouse's returns queue: what's still to come back, what's back and
// waiting for inspection, and the returned stock.

import { Fragment, useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import axios from "axios";
import { toast } from "react-toastify";
import { getErrorMessage } from "@/lib/toastError";
import { format } from "date-fns";
import { ReturnedStockPanel } from "./ReturnedStockPanel";
import { receiveStep } from "@/lib/returns/receiveStep";
import { parseLocalDate } from "@/lib/dateUtils";

interface QueueReturn {
  id: number;
  returnNumber: string;
  status: string;
  reason: string;
  orderno: string;
  customerName: string;
  productName: string | null;
  quantity: number;
  pickupRequired: boolean;
  pickupDate: string | null;
  inspectionCondition: string | null;
  inspectionNotes: string | null;
  receivedLocationName: string | null;
  created: string;
}

type Tab = "receive" | "inspection" | "stock";

const STATUS_LABELS: Record<string, string> = {
  INITIATED: "Initiated",
  PICKUP_SCHEDULED: "Pickup Scheduled",
  PICKUP_COMPLETED: "Pickup Completed",
  RECEIVED: "Received",
  INSPECTED: "Inspected",
  RESTOCKED: "Restocked",
  WRITTEN_OFF: "Written Off",
  CANCELLED: "Cancelled",
};

const STATUS_STYLES: Record<string, string> = {
  INITIATED: "bg-brand-gray/20 text-brand-gray",
  PICKUP_SCHEDULED: "bg-blue-100 text-blue-800",
  PICKUP_COMPLETED: "bg-blue-100 text-blue-800",
  RECEIVED: "bg-yellow-100 text-yellow-800",
  INSPECTED: "bg-orange-100 text-orange-800",
  RESTOCKED: "bg-green-100 text-green-800",
  WRITTEN_OFF: "bg-red-100 text-red-800",
  CANCELLED: "bg-red-100 text-red-800",
};

export function ReturnsQueueView() {
  const [tab, setTab] = useState<Tab>("receive");
  const [returns, setReturns] = useState<Record<"receive" | "inspection", QueueReturn[]>>({
    receive: [],
    inspection: [],
  });
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [inspectionForm, setInspectionForm] = useState<{
    condition: string;
    notes: string;
  }>({ condition: "", notes: "" });
  const [submitting, setSubmitting] = useState(false);

  const loadData = async () => {
    setLoading(true);
    try {
      const [receiveRes, inspectionRes] = await Promise.all([
        axios.get("/api/warehouse/returns/queue?tab=receive"),
        axios.get("/api/warehouse/returns/queue?tab=inspection"),
      ]);
      setReturns({
        receive: receiveRes.data.returns,
        inspection: inspectionRes.data.returns,
      });
    } catch {
      setReturns({ receive: [], inspection: [] });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const updateStatus = async (id: number, status: string, fields?: Record<string, unknown>) => {
    setSubmitting(true);
    try {
      await axios.put(`/api/returns/${id}/status`, { status, ...fields });
      toast.success(`Return updated to ${STATUS_LABELS[status] || status}`);
      setExpandedId(null);
      setInspectionForm({ condition: "", notes: "" });
      await loadData();
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, "Couldn't update the return."));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSchedule = async (id: number) => {
    await updateStatus(id, "PICKUP_SCHEDULED");
  };

  // Picked up or brought in, it's one request: the server logs a pickup's step too.
  const handleReceived = async (id: number) => {
    setSubmitting(true);
    try {
      await axios.put(`/api/returns/${id}/status`, { status: "RECEIVED" });
      toast.success("Return received");
      await loadData();
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, "Couldn't mark the return received."));
    } finally {
      setSubmitting(false);
    }
  };

  const handleInspect = async (id: number) => {
    if (!inspectionForm.condition) {
      toast.error("Please select a condition");
      return;
    }
    await updateStatus(id, "INSPECTED", {
      inspectionCondition: inspectionForm.condition,
      inspectionNotes: inspectionForm.notes || undefined,
    });
  };

  const tabs: { key: Tab; label: string }[] = [
    { key: "receive", label: "To Receive" },
    { key: "inspection", label: "Awaiting Inspection" },
    // Putting a returned piece back or writing it off is not a step the
    // customer's return waits on: it is the store's returned-stock queue.
    { key: "stock", label: "Returned stock" },
  ];

  return (
    <div className="py-2 space-y-4 font-serif">
      <h1 className="text-2xl text-brand-blue font-semibold">Returns Queue</h1>

      <div className="flex gap-1 border-b border-brand-gray/20">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-4 py-2 text-sm font-medium transition border-b-2 -mb-px ${
              tab === t.key
                ? "border-brand-blue text-brand-blue"
                : "border-transparent text-brand-gray hover:text-brand-black"
            }`}
          >
            {t.label}
            {t.key === "stock" ? "" : ` (${returns[t.key].length})`}
          </button>
        ))}
      </div>

      {loading && <p className="text-brand-gray">Loading...</p>}
      {!loading && tab === "receive" && (
        <ReceiveTable
          returns={returns.receive}
          submitting={submitting}
          onSchedule={handleSchedule}
          onReceived={handleReceived}
        />
      )}
      {!loading && tab === "inspection" && (
        <InspectionTable
          returns={returns.inspection}
          expandedId={expandedId}
          inspectionForm={inspectionForm}
          submitting={submitting}
          onToggleExpand={(id) => {
            if (expandedId === id) {
              setExpandedId(null);
              setInspectionForm({ condition: "", notes: "" });
            } else {
              setExpandedId(id);
              setInspectionForm({ condition: "", notes: "" });
            }
          }}
          onFormChange={setInspectionForm}
          onSubmit={handleInspect}
        />
      )}
      {!loading && tab === "stock" && <ReturnedStockPanel />}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`text-xs px-2 py-0.5 rounded ${STATUS_STYLES[status] || "bg-brand-gray/20 text-brand-gray"}`}
    >
      {STATUS_LABELS[status] || status}
    </span>
  );
}

function EmptyRow({ colSpan, message }: { colSpan: number; message: string }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-4 py-8 text-center text-brand-gray">
        {message}
      </td>
    </tr>
  );
}

function ReceiveTable({
  returns,
  submitting,
  onSchedule,
  onReceived,
}: {
  returns: QueueReturn[];
  submitting: boolean;
  onSchedule: (id: number) => void;
  onReceived: (id: number) => void;
}) {
  return (
    <div className="bg-white rounded-lg border border-brand-gray/20 shadow-md overflow-hidden">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-brand-gray/20 bg-brand-stripe">
            <th className="text-left px-4 py-3 font-medium text-brand-gray">Return #</th>
            <th className="text-left px-4 py-3 font-medium text-brand-gray">Order #</th>
            <th className="text-left px-4 py-3 font-medium text-brand-gray">Customer</th>
            <th className="text-left px-4 py-3 font-medium text-brand-gray">Product</th>
            <th className="text-left px-4 py-3 font-medium text-brand-gray w-[120px]">Pickup</th>
            <th className="text-left px-4 py-3 font-medium text-brand-gray w-[120px]">Status</th>
            <th className="text-right px-4 py-3 font-medium text-brand-gray w-[160px]">Actions</th>
          </tr>
        </thead>
        <tbody>
          {returns.length === 0 ? (
            <EmptyRow colSpan={7} message="Nothing waiting to come back" />
          ) : (
            returns.map((r) => (
              <tr key={r.id} className="border-b border-brand-gray/10 hover:bg-brand-stripe/50">
                <td className="px-4 py-2 text-brand-black font-medium">{r.returnNumber}</td>
                <td className="px-4 py-2 text-brand-gray">{r.orderno}</td>
                <td className="px-4 py-2 text-brand-gray">{r.customerName}</td>
                <td className="px-4 py-2 text-brand-gray">{r.productName || "--"}</td>
                <td className="px-4 py-2 text-brand-gray text-xs">{pickupLabel(r)}</td>
                <td className="px-4 py-2">
                  <StatusBadge status={r.status} />
                </td>
                <td className="px-4 py-2 text-right">
                  <ReceiveButton
                    step={receiveStep(r.status, r.pickupRequired)}
                    disabled={submitting}
                    onSchedule={() => onSchedule(r.id)}
                    onReceived={() => onReceived(r.id)}
                  />
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

function pickupLabel(r: QueueReturn): string {
  if (!r.pickupRequired) return "Customer brings it";
  return r.pickupDate ? format(parseLocalDate(r.pickupDate), "MMM d") : "--";
}

function ReceiveButton({
  step,
  disabled,
  onSchedule,
  onReceived,
}: {
  step: ReturnType<typeof receiveStep>;
  disabled: boolean;
  onSchedule: () => void;
  onReceived: () => void;
}) {
  if (step === "schedule") {
    return (
      <Button size="sm" variant="outline" disabled={disabled} onClick={onSchedule}>
        Schedule
      </Button>
    );
  }
  if (step === null) return null;
  return (
    <Button size="sm" disabled={disabled} onClick={onReceived}>
      {step === "pickedUp" ? "Picked Up" : "Received"}
    </Button>
  );
}

function InspectionTable({
  returns,
  expandedId,
  inspectionForm,
  submitting,
  onToggleExpand,
  onFormChange,
  onSubmit,
}: {
  returns: QueueReturn[];
  expandedId: number | null;
  inspectionForm: { condition: string; notes: string };
  submitting: boolean;
  onToggleExpand: (id: number) => void;
  onFormChange: (form: { condition: string; notes: string }) => void;
  onSubmit: (id: number) => void;
}) {
  return (
    <div className="bg-white rounded-lg border border-brand-gray/20 shadow-md overflow-hidden">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-brand-gray/20 bg-brand-stripe">
            <th className="text-left px-4 py-3 font-medium text-brand-gray">Return #</th>
            <th className="text-left px-4 py-3 font-medium text-brand-gray">Order #</th>
            <th className="text-left px-4 py-3 font-medium text-brand-gray">Customer</th>
            <th className="text-left px-4 py-3 font-medium text-brand-gray">Product</th>
            <th className="text-left px-4 py-3 font-medium text-brand-gray w-[120px]">Location</th>
            <th className="text-right px-4 py-3 font-medium text-brand-gray w-[100px]">Actions</th>
          </tr>
        </thead>
        <tbody>
          {returns.length === 0 ? (
            <EmptyRow colSpan={6} message="No returns awaiting inspection" />
          ) : (
            returns.map((r) => (
              <Fragment key={r.id}>
                <tr className="border-b border-brand-gray/10 hover:bg-brand-stripe/50">
                  <td className="px-4 py-2 text-brand-black font-medium">{r.returnNumber}</td>
                  <td className="px-4 py-2 text-brand-gray">{r.orderno}</td>
                  <td className="px-4 py-2 text-brand-gray">{r.customerName}</td>
                  <td className="px-4 py-2 text-brand-gray">{r.productName || "--"}</td>
                  <td className="px-4 py-2 text-brand-gray text-xs">
                    {r.receivedLocationName || "--"}
                  </td>
                  <td className="px-4 py-2 text-right">
                    <Button
                      size="sm"
                      variant={expandedId === r.id ? "secondary" : "outline"}
                      onClick={() => onToggleExpand(r.id)}
                    >
                      {expandedId === r.id ? "Cancel" : "Inspect"}
                    </Button>
                  </td>
                </tr>
                {expandedId === r.id && (
                  <tr key={`${r.id}-form`} className="border-b border-brand-gray/10 bg-brand-linen">
                    <td colSpan={6} className="px-4 py-4">
                      <div className="flex flex-wrap items-end gap-4">
                        <div>
                          <label className="block text-xs font-medium text-brand-gray mb-1">
                            Condition
                          </label>
                          <select
                            className="border border-brand-gray/30 rounded px-3 py-2 text-sm min-w-[180px]"
                            value={inspectionForm.condition}
                            onChange={(e) =>
                              onFormChange({ ...inspectionForm, condition: e.target.value })
                            }
                          >
                            <option value="">Select condition...</option>
                            <option value="LIKE_NEW">Like New</option>
                            <option value="MINOR_DAMAGE">Minor Damage</option>
                            <option value="MAJOR_DAMAGE">Major Damage</option>
                            <option value="UNSALVAGEABLE">Unsalvageable</option>
                          </select>
                        </div>
                        <div className="flex-1 min-w-[200px]">
                          <label className="block text-xs font-medium text-brand-gray mb-1">
                            Notes
                          </label>
                          <textarea
                            className="border border-brand-gray/30 rounded px-3 py-2 text-sm w-full"
                            rows={2}
                            placeholder="Inspection notes..."
                            value={inspectionForm.notes}
                            onChange={(e) =>
                              onFormChange({ ...inspectionForm, notes: e.target.value })
                            }
                          />
                        </div>
                        <Button disabled={submitting} onClick={() => onSubmit(r.id)}>
                          Submit Inspection
                        </Button>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
