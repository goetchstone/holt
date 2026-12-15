"use client";

// /app/src/app/(dashboard)/app/dispatch/driver/DriverView.tsx
//
// Driver delivery view: focused mobile screen for the signed-in driver's
// in-progress run (lib/fulfilment/driverRun.ts), with per-stop arrive/complete
// actions, signature + photo proof capture, and a completion summary. Reads the
// shared /api/dispatch/* REST endpoints.
//
// Completing a delivery says how many of each line went (fewer is a part
// delivery: the rest stays with the order for a later run). A stop that could
// not be done goes back to dispatch with the reason. A return pickup is a stop
// that collects the returned piece (lib/fulfilment/stops.ts).

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import SignatureCapture from "@/components/dispatch/SignatureCapture";
import axios from "axios";
import { toast } from "react-toastify";
import { format } from "date-fns";
import Link from "next/link";
import { Check, MapPin, Phone, Truck } from "lucide-react";
import { getErrorMessage } from "@/lib/toastError";
import { deliveredPayload, openStopLines } from "@/lib/fulfilment/deliveredLines";
import type { StopCompletion } from "@/lib/fulfilment/stops";
import { CouldNotForm, DeliveredCounts, PickupItems, type StopReturn } from "./StopParts";
import { type DriverRunChoice, driverRunChoice } from "@/lib/fulfilment/driverRun";
import { type SelectedOrderFlag, flagRefsOf } from "@/lib/sales/orderFlagsShared";
import { OrderFlagChip } from "@/app/(dashboard)/app/sales/orders/[id]/OrderFlagsPanel";

type LineItem = {
  id: number;
  productId: number | null;
  productName: string | null;
  orderedQuantity: number;
  fulfilledQty: number | string | null;
  lineItemStatus: string;
};

type Customer = {
  id: number;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
};

type Address = {
  address1: string;
  address2?: string | null;
  city: string;
  state: string;
  zip: string;
};

type ServiceAppointment = {
  id: number;
  appointmentNumber: string;
  type: string;
  return: StopReturn | null;
  accessInstructions: string | null;
  notes: string | null;
  customer: Customer | null;
  address: Address | null;
  salesOrder: {
    id: number;
    orderno: string;
    lineItems: LineItem[];
    /** The store's flags, as the run's query selected them (flagRefsOf). */
    flags?: SelectedOrderFlag[];
  } | null;
};

type Stop = {
  id: number;
  stopOrder: number;
  status: string;
  completedAt: string | null;
  recipientName: string | null;
  serviceAppointment: ServiceAppointment;
};

type DeliveryRun = {
  id: number;
  runNumber: string;
  runDate: string;
  status: string;
  vehicle: { id: number; name: string };
  driver: { id: number; displayName: string } | null;
  stops: Stop[];
};

export function DriverView() {
  const [run, setRun] = useState<DeliveryRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [completingStopId, setCompletingStopId] = useState<number | null>(null);
  const [signatureData, setSignatureData] = useState<string | null>(null);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [counts, setCounts] = useState<Record<number, number>>({});
  const [failingStopId, setFailingStopId] = useState<number | null>(null);
  const [chosenRunId, setChosenRunId] = useState<number | null>(null);
  const [choice, setChoice] = useState<DriverRunChoice<DeliveryRun> | null>(null);

  const fetchActiveRun = useCallback(async () => {
    try {
      let runId = chosenRunId;
      if (runId === null) {
        const today = format(new Date(), "yyyy-MM-dd");
        const inProgress = `/api/dispatch/runs?date=${today}&status=IN_PROGRESS`;
        const [mine, all] = await Promise.all([
          axios.get(`${inProgress}&driver=me`),
          axios.get(inProgress),
        ]);
        const picked = driverRunChoice<DeliveryRun>(mine.data.runs || [], all.data.runs || []);
        setChoice(picked);
        if (picked.kind !== "open") {
          setRun(null);
          return;
        }
        runId = picked.run.id;
      }

      const detail = await axios.get(`/api/dispatch/runs/${runId}`);
      setRun(detail.data);
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to load delivery run"));
    } finally {
      setLoading(false);
    }
  }, [chosenRunId]);

  useEffect(() => {
    fetchActiveRun();
  }, [fetchActiveRun]);

  async function markArrived(stopId: number) {
    try {
      await axios.put(`/api/dispatch/stops/${stopId}`, { status: "ARRIVED" });
      toast.success("Marked as arrived");
      fetchActiveRun();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to update stop"));
    }
  }

  function startCompletion(stopId: number) {
    setCompletingStopId(stopId);
    setFailingStopId(null);
    setSignatureData(null);
    setPhotoFile(null);
    setCounts({});
  }

  async function markCouldNot(stopId: number, reason: string) {
    setSubmitting(true);
    try {
      await axios.put(`/api/dispatch/stops/${stopId}`, { failReason: reason });
      toast.success("Back to dispatch");
      setFailingStopId(null);
      fetchActiveRun();
    } catch (err) {
      toast.error(getErrorMessage(err, "Could not send it back to dispatch"));
    } finally {
      setSubmitting(false);
    }
  }

  async function submitProofAndComplete(stop: Stop) {
    const stopId = stop.id;
    if (!signatureData && !photoFile) {
      toast.error("Capture a signature or photo before completing");
      return;
    }

    setSubmitting(true);
    try {
      // Upload proof
      const formData = new FormData();
      if (signatureData) {
        formData.append("signature", signatureData);
      }
      if (photoFile) {
        formData.append("photo", photoFile);
      }

      await axios.post(`/api/dispatch/stops/${stopId}/proof`, formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });

      // Mark completed, with what went for a delivery.
      const pickup = stop.serviceAppointment.type === "RETURN_PICKUP";
      const open = openStopLines(stop.serviceAppointment.salesOrder?.lineItems ?? []);
      const res = await axios.put(`/api/dispatch/stops/${stopId}`, {
        status: "COMPLETED",
        ...(pickup ? {} : { delivered: deliveredPayload(open, counts) }),
      });
      toast.success(completionMessage(res.data?.completion, pickup));
      setCompletingStopId(null);
      setSignatureData(null);
      setPhotoFile(null);
      fetchActiveRun();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to complete delivery"));
    } finally {
      setSubmitting(false);
    }
  }

  async function completeRun() {
    if (!run) return;
    try {
      await axios.put(`/api/dispatch/runs/${run.id}/status`, { status: "COMPLETED" });
      toast.success("Run completed");
      setRun(null);
      if (chosenRunId === null) fetchActiveRun();
      else setChosenRunId(null);
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to complete run"));
    }
  }

  const completedCount = run?.stops.filter((s) => s.status === "COMPLETED").length ?? 0;
  const totalStops = run?.stops.length ?? 0;
  const allCompleted = run ? completedCount === totalStops && totalStops > 0 : false;

  // Find the next incomplete stop
  // Only COMPLETED is skipped. A stop that could not be delivered goes back to
  // PENDING and stays in the queue -- skipping it here is exactly how a stop
  // could be silently abandoned: never delivered, never invoiced, nobody told.
  const nextStopId = run?.stops.find((s) => s.status !== "COMPLETED")?.id;

  if (loading) {
    return (
      <DriverLayout>
        <div className="text-center py-12 text-brand-gray">Loading...</div>
      </DriverLayout>
    );
  }

  if (!run && choice?.kind === "choose") {
    return (
      <DriverLayout>
        <div className="py-8 px-4">
          <Truck className="w-12 h-12 text-brand-gray/40 mx-auto mb-4" />
          <p className="text-brand-navy text-lg text-center mb-1">
            {choice.mine
              ? "You drive more than one run in progress today"
              : "No run in progress today has you as its driver"}
          </p>
          <p className="text-brand-gray text-sm text-center mb-6">
            {choice.mine
              ? "Choose the one you're on."
              : "Choose the run you're on, or ask dispatch to name you its driver."}
          </p>
          <div className="space-y-3">
            {choice.runs.map((r) => (
              <button
                key={r.id}
                onClick={() => {
                  setLoading(true);
                  setChosenRunId(r.id);
                }}
                className="w-full min-h-[60px] text-left bg-white border border-brand-gray/10 rounded-lg p-4 hover:bg-brand-stripe transition"
              >
                <span className="block font-semibold text-brand-navy">{r.runNumber}</span>
                <span className="block text-sm text-brand-gray">
                  {r.vehicle.name} · {r.driver?.displayName ?? "No driver named"}
                </span>
              </button>
            ))}
          </div>
        </div>
      </DriverLayout>
    );
  }

  if (!run) {
    return (
      <DriverLayout>
        <div className="text-center py-16 px-6">
          <Truck className="w-12 h-12 text-brand-gray/40 mx-auto mb-4" />
          <p className="text-brand-gray text-lg mb-6">No delivery run is in progress today</p>
          <Link
            href="/app/dispatch"
            className="text-brand-blue hover:underline min-h-[60px] inline-flex items-center text-base"
          >
            Back to Dispatch Board
          </Link>
        </div>
      </DriverLayout>
    );
  }

  // Summary screen when all stops completed
  if (allCompleted) {
    return (
      <DriverLayout>
        <div className="px-4 py-6">
          <div className="text-center py-12">
            <div className="w-16 h-16 rounded-full bg-green-100 flex items-center justify-center mx-auto mb-4">
              <Check className="w-8 h-8 text-green-600" />
            </div>
            <h2 className="font-serif text-xl text-brand-navy mb-2">All Deliveries Complete</h2>
            <p className="text-brand-gray mb-2">{totalStops} stops completed</p>
            <p className="text-brand-gray text-sm mb-8">Return to base</p>
            <Button
              fullWidth
              onClick={completeRun}
              className="min-h-[60px] text-base bg-green-600 hover:bg-green-700"
            >
              Complete Run
            </Button>
          </div>
        </div>
      </DriverLayout>
    );
  }

  return (
    <DriverLayout>
      {/* Header */}
      <div className="px-4 py-3 bg-white border-b border-brand-gray/10">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-serif text-lg text-brand-navy">{run.runNumber}</h1>
            <p className="text-xs text-brand-gray">{run.vehicle.name}</p>
          </div>
          <div className="text-right">
            <span className="text-sm font-semibold text-brand-navy">
              {completedCount} of {totalStops}
            </span>
            <p className="text-xs text-brand-gray">completed</p>
          </div>
        </div>

        {/* Progress bar */}
        <div className="mt-2 h-2 bg-brand-stripe rounded-full overflow-hidden">
          <div
            className="h-full bg-brand-gold rounded-full transition-all"
            style={{ width: totalStops > 0 ? `${(completedCount / totalStops) * 100}%` : "0%" }}
          />
        </div>
      </div>

      {/* Stop list */}
      <div className="px-4 py-4 space-y-4">
        {run.stops.map((stop) => {
          const appt = stop.serviceAppointment;
          const customerName = appt.customer
            ? `${appt.customer.firstName || ""} ${appt.customer.lastName || ""}`.trim()
            : "Unknown Customer";

          const isNext = stop.id === nextStopId;
          const isCompleting = stop.id === completingStopId;
          const isFailing = stop.id === failingStopId;
          const isPickup = appt.type === "RETURN_PICKUP";
          const openLines = openStopLines(appt.salesOrder?.lineItems ?? []);
          const fullAddress = appt.address
            ? [
                appt.address.address1,
                appt.address.address2,
                `${appt.address.city}, ${appt.address.state} ${appt.address.zip}`,
              ]
                .filter(Boolean)
                .join(", ")
            : null;

          const encodedAddress = fullAddress ? encodeURIComponent(fullAddress) : null;

          return (
            <div
              key={stop.id}
              className={`bg-white rounded-lg border p-4 ${
                isNext && stop.status !== "COMPLETED"
                  ? "border-brand-blue border-2 shadow-md"
                  : stop.status === "COMPLETED"
                    ? "border-green-200 bg-green-50/30"
                    : "border-brand-gray/10"
              }`}
            >
              {/* Stop header */}
              <div className="flex items-start justify-between mb-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`text-sm font-semibold w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${
                      stop.status === "COMPLETED"
                        ? "bg-green-100 text-green-700"
                        : "bg-brand-blue text-white"
                    }`}
                  >
                    {stop.status === "COMPLETED" ? <Check className="w-4 h-4" /> : stop.stopOrder}
                  </span>
                  <StopStatusBadge status={stop.status} />
                </div>
              </div>

              {/* Customer name */}
              <h3 className="text-lg font-semibold text-brand-navy mb-1">{customerName}</h3>

              {/* The store's flags on the order (GAP-07): "Call before delivery", "Fragile". */}
              {appt.salesOrder?.flags && appt.salesOrder.flags.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1">
                  {flagRefsOf(appt.salesOrder.flags).map((f) => (
                    <OrderFlagChip key={f.id} flag={f} />
                  ))}
                </div>
              )}

              {/* Address as map link */}
              {fullAddress && encodedAddress && (
                <a
                  href={`https://maps.apple.com/?daddr=${encodedAddress}`}
                  className="flex items-start gap-2 text-sm text-brand-blue hover:underline mb-2 min-h-[44px]"
                >
                  <MapPin className="w-4 h-4 mt-0.5 shrink-0" />
                  <span>{fullAddress}</span>
                </a>
              )}

              {/* Phone */}
              {appt.customer?.phone && (
                <a
                  href={`tel:${appt.customer.phone}`}
                  className="flex items-center gap-2 text-sm text-brand-blue hover:underline mb-2 min-h-[44px]"
                >
                  <Phone className="w-4 h-4 shrink-0" />
                  <span>{appt.customer.phone}</span>
                </a>
              )}

              {/* Items */}
              {isPickup && appt.return && <PickupItems ret={appt.return} />}
              {!isPickup && appt.salesOrder && appt.salesOrder.lineItems.length > 0 && (
                <div className="mt-2 bg-brand-linen rounded-lg p-3">
                  <p className="text-xs font-semibold text-brand-gray uppercase tracking-wide mb-1">
                    Items
                  </p>
                  {appt.salesOrder.lineItems.map((li) => (
                    <div key={li.id} className="text-sm text-brand-navy">
                      {li.productName || "Unnamed item"}
                      {Number(li.orderedQuantity) > 1 && (
                        <span className="text-brand-gray ml-1">x{Number(li.orderedQuantity)}</span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Access instructions */}
              {appt.accessInstructions && (
                <div className="mt-2 text-sm text-brand-gray">
                  <span className="font-semibold">Access: </span>
                  {appt.accessInstructions}
                </div>
              )}

              {/* Notes */}
              {appt.notes && (
                <div className="mt-1 text-sm text-brand-gray">
                  <span className="font-semibold">Notes: </span>
                  {appt.notes}
                </div>
              )}

              {/* Actions */}
              <div className="mt-4">
                {(stop.status === "PENDING" || stop.status === "EN_ROUTE") && (
                  <button
                    onClick={() => markArrived(stop.id)}
                    className="w-full min-h-[60px] bg-brand-blue text-white font-serif font-semibold text-base rounded-lg shadow-md hover:bg-brand-black transition"
                  >
                    Mark Arrived
                  </button>
                )}

                {stop.status === "ARRIVED" && !isCompleting && !isFailing && (
                  <div className="space-y-2">
                    <button
                      onClick={() => startCompletion(stop.id)}
                      className="w-full min-h-[60px] bg-green-600 text-white font-serif font-semibold text-base rounded-lg shadow-md hover:bg-green-700 transition"
                    >
                      {isPickup ? "Complete Pickup" : "Complete Delivery"}
                    </button>
                    <button
                      onClick={() => {
                        setCompletingStopId(null);
                        setFailingStopId(stop.id);
                      }}
                      className="w-full min-h-[60px] border border-red-300 text-red-700 font-semibold text-base rounded-lg"
                    >
                      {isPickup ? "Couldn't collect" : "Couldn't deliver"}
                    </button>
                  </div>
                )}

                {isFailing && (
                  <CouldNotForm
                    pickup={isPickup}
                    busy={submitting}
                    onSubmit={(reason) => markCouldNot(stop.id, reason)}
                    onCancel={() => setFailingStopId(null)}
                  />
                )}

                {isCompleting && (
                  <div className="space-y-4 border-t border-brand-gray/10 pt-4">
                    {!isPickup && (
                      <DeliveredCounts
                        lines={openLines}
                        counts={counts}
                        onChange={(lineId, q) => setCounts((c) => ({ ...c, [lineId]: q }))}
                      />
                    )}
                    <SignatureCapture
                      onSave={(data) => setSignatureData(data)}
                      width={600}
                      height={200}
                    />

                    {signatureData && (
                      <p className="text-sm text-green-600 font-semibold">Signature captured</p>
                    )}

                    <div>
                      <label className="block text-sm text-brand-gray mb-1">Photo (optional)</label>
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        onChange={(e) => {
                          const file = e.target.files?.[0] || null;
                          setPhotoFile(file);
                        }}
                        className="block w-full text-sm text-brand-gray min-h-[44px]"
                      />
                    </div>

                    <button
                      onClick={() => submitProofAndComplete(stop)}
                      disabled={submitting || (!signatureData && !photoFile)}
                      className="w-full min-h-[60px] bg-green-600 text-white font-serif font-semibold text-base rounded-lg shadow-md hover:bg-green-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {submitting ? "Submitting..." : "Submit and Complete"}
                    </button>
                  </div>
                )}

                {stop.status === "COMPLETED" && (
                  <div className="flex items-center gap-2 text-sm text-green-600">
                    <Check className="w-4 h-4" />
                    <span>
                      Completed
                      {stop.completedAt && (
                        <span className="text-brand-gray ml-1">
                          at {format(new Date(stop.completedAt), "h:mm a")}
                        </span>
                      )}
                      {stop.recipientName && (
                        <span className="text-brand-gray ml-1">- {stop.recipientName}</span>
                      )}
                    </span>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </DriverLayout>
  );
}

/** What the server did (lib/fulfilment/stops.ts), never what was asked. */
function completionMessage(completion: StopCompletion | null | undefined, pickup: boolean): string {
  if (!completion?.claimed) return "This stop was already completed";
  if (pickup) return completion.pickedUp ? "Pickup completed" : "Stop completed";
  if (completion.delivery && !completion.delivery.changed) {
    return "Stop completed: the order was already recorded as delivered";
  }
  if (completion.delivery && !completion.delivery.complete) {
    return "Part delivery recorded: the rest is back with dispatch";
  }
  return "Delivery completed";
}

function DriverLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-brand-linen">{children}</div>;
}

function StopStatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    PENDING: "bg-brand-stripe text-brand-gray",
    EN_ROUTE: "bg-brand-blue/10 text-brand-blue",
    ARRIVED: "bg-brand-gold/10 text-brand-gold",
    COMPLETED: "bg-green-50 text-green-700",
  };

  return (
    <span
      className={`text-xs px-2 py-0.5 rounded-full ${colors[status] || "bg-brand-stripe text-brand-gray"}`}
    >
      {status.replace("_", " ")}
    </span>
  );
}
