// /app/src/lib/returns/receiveStep.ts
//
// The one button that brings a return's piece back to the store, shared by the
// return's page and the warehouse queue so neither leaves a return stranded.

/** Statuses whose piece isn't back at the store yet: the queue's To Receive tab. */
export const TO_RECEIVE_STATUSES = ["INITIATED", "PICKUP_SCHEDULED", "PICKUP_COMPLETED"] as const;

export type ReceiveStep = "schedule" | "pickedUp" | "received";

/**
 * The next step toward receiving the piece, or null once it's back (or the return
 * is over). A store pickup is scheduled, then picked up and received in one step;
 * a piece the customer brings in, or a driver has on the truck, is just received.
 */
export function receiveStep(status: string, pickupRequired: boolean): ReceiveStep | null {
  switch (status) {
    case "INITIATED":
      return pickupRequired ? "schedule" : "received";
    case "PICKUP_SCHEDULED":
      return "pickedUp";
    case "PICKUP_COMPLETED":
      return "received";
    default:
      return null;
  }
}
