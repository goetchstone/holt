"use client";

// /app/src/app/(dashboard)/app/purchasing/orders/[id]/ReturnToVendor.tsx
//
// Return to vendor: choose how many of each received line go back and the
// place they leave from. It writes a return PO and its RL, and the units leave
// stock now (POST /api/purchasing/orders/[id]/return-to-vendor,
// lib/purchasing/vendorReturn.ts). The vendor's credit memo is entered on the
// RL in Purchase Journal.

import { useEffect, useState } from "react";
import axios from "axios";
import { toast } from "react-toastify";
import Modal from "@/components/ui/Modal";
import { getErrorMessage } from "@/lib/toastError";

const INPUT = "w-full border border-brand-gray/30 rounded px-3 py-2 text-sm";

interface Place {
  id: number;
  name: string;
  isActive: boolean;
}

interface Store {
  id: number;
  name: string;
  isActive: boolean;
  defaultReceivingStockLocationId: number | null;
  stockLocations: Place[];
}

export interface ReturnableLine {
  id: number;
  label: string;
  totalReceived: number;
}

export function ReturnToVendorModal({
  poId,
  vendorName,
  defaultStoreId,
  lines,
  onClose,
  onDone,
}: Readonly<{
  poId: number;
  vendorName: string;
  defaultStoreId: number | null;
  lines: ReturnableLine[];
  onClose: () => void;
  onDone: (returnPoId: number, message: string) => void;
}>) {
  const [stores, setStores] = useState<Store[]>([]);
  const [storeId, setStoreId] = useState<number | null>(null);
  const [placeId, setPlaceId] = useState<number | null>(null);
  const [reference, setReference] = useState("");
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    axios
      .get("/api/store-locations/stock-locations", { params: { isActive: "true" } })
      .then((res) => {
        const list = res.data.locations as Store[];
        setStores(list);
        const store = list.find((s) => s.id === defaultStoreId) ?? list[0];
        if (store) {
          setStoreId(store.id);
          setPlaceId(store.defaultReceivingStockLocationId ?? store.stockLocations[0]?.id ?? null);
        }
      })
      .catch((err) => toast.error(getErrorMessage(err, "Couldn't load the stores and places.")));
  }, [defaultStoreId]);

  const store = stores.find((s) => s.id === storeId);
  const places = (store?.stockLocations ?? []).filter((p) => p.isActive);

  const send = async () => {
    const chosen = lines
      .map((l) => ({ purchaseOrderItemId: l.id, quantity: Number(quantities[l.id] || 0) }))
      .filter((l) => l.quantity > 0);
    if (chosen.length === 0) {
      toast.error("Enter how many of a line go back.");
      return;
    }
    setSaving(true);
    try {
      const res = await axios.post(`/api/purchasing/orders/${poId}/return-to-vendor`, {
        storeLocationId: storeId,
        stockLocationId: placeId,
        lines: chosen,
        vendorReference: reference,
      });
      onDone(
        res.data.purchaseOrderId,
        `Sent back on ${res.data.poNumber}, ${res.data.receivingLog.number}. Enter the vendor's credit on it in Purchase Journal.`,
      );
    } catch (err) {
      toast.error(getErrorMessage(err, "Couldn't return the goods."));
      setSaving(false);
    }
  };

  return (
    <Modal
      title={`Return to ${vendorName}`}
      onClose={onClose}
      onSave={send}
      saving={saving}
      saveLabel="Send back"
      savingLabel="Sending back..."
    >
      <div className="space-y-3 text-left text-sm">
        <p>
          The units leave free stock at the place you choose now. A return PO and its RL are
          written, and every amount on them is negative.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="mb-1 block text-brand-gray">From store</span>
            <select
              className={INPUT}
              value={storeId ?? ""}
              onChange={(e) => {
                const next = stores.find((s) => s.id === Number(e.target.value));
                setStoreId(next?.id ?? null);
                setPlaceId(
                  next?.defaultReceivingStockLocationId ?? next?.stockLocations[0]?.id ?? null,
                );
              }}
            >
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-brand-gray">Place</span>
            <select
              className={INPUT}
              value={placeId ?? ""}
              onChange={(e) => setPlaceId(Number(e.target.value))}
            >
              {places.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="block">
          <span className="mb-1 block text-brand-gray">Vendor&apos;s return number (RMA)</span>
          <input
            className={INPUT}
            maxLength={60}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
          />
        </label>
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className="p-1 text-left">Line</th>
              <th className="p-1 text-right">Received</th>
              <th className="p-1 text-right">Send back</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}>
                <td className="p-1">{l.label}</td>
                <td className="p-1 text-right">{l.totalReceived}</td>
                <td className="p-1">
                  <input
                    type="number"
                    min="0"
                    step="any"
                    aria-label={`How many of ${l.label} go back`}
                    className={`${INPUT} text-right`}
                    value={quantities[l.id] ?? ""}
                    onChange={(e) => setQuantities({ ...quantities, [l.id]: e.target.value })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}
