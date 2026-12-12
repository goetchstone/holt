// /app/__tests__/lib/receiveStep.test.ts

import { ReturnStatus } from "@prisma/client";
import { isValidTransition } from "@/lib/returnService";
import { receiveStep, TO_RECEIVE_STATUSES } from "@/lib/returns/receiveStep";

const ALL = Object.values(ReturnStatus);

describe("receiveStep", () => {
  it.each([
    ["INITIATED", true, "schedule"],
    ["INITIATED", false, "received"],
    ["PICKUP_SCHEDULED", true, "pickedUp"],
    ["PICKUP_COMPLETED", true, "received"],
  ] as const)("%s (pickup %s) -> %s", (status, pickup, step) => {
    expect(receiveStep(status, pickup)).toBe(step);
  });

  it("offers nothing once the piece is back or the return is over", () => {
    const back = ALL.filter((s) => !(TO_RECEIVE_STATUSES as readonly string[]).includes(s));
    expect(back.filter((s) => receiveStep(s, true) ?? receiveStep(s, false))).toEqual([]);
  });

  // The stranding bug: a status in the To Receive tab with no button, or a
  // button the server refuses.
  it("gives every status in the To Receive tab a step the server allows", () => {
    for (const status of TO_RECEIVE_STATUSES) {
      for (const pickup of [true, false]) {
        const step = receiveStep(status, pickup);
        if (status !== "INITIATED" && !pickup) continue; // a drop-off is never scheduled
        expect({ status, pickup, step: step !== null }).toEqual({ status, pickup, step: true });
        const target = step === "schedule" ? "PICKUP_SCHEDULED" : "RECEIVED";
        expect({ status, target, ok: isValidTransition(status, target) }).toEqual({
          status,
          target,
          ok: true,
        });
      }
    }
  });

  it("leaves inspection to received returns only", () => {
    expect(isValidTransition("PICKUP_COMPLETED", "INSPECTED")).toBe(false);
  });
});
