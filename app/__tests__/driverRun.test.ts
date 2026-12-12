// /app/__tests__/driverRun.test.ts
//
// Which run the driver's screen opens (lib/fulfilment/driverRun.ts): never the
// first in-progress run of the day whoever drives it.

import { driverRunChoice } from "@/lib/fulfilment/driverRun";

const run = (id: number) => ({ id });

describe("driverRunChoice", () => {
  it("opens the one run the caller drives", () => {
    expect(driverRunChoice([run(2)], [run(1), run(2), run(3)])).toEqual({
      kind: "open",
      run: run(2),
    });
  });

  it("asks which, when the caller drives more than one", () => {
    expect(driverRunChoice([run(2), run(3)], [run(1), run(2), run(3)])).toEqual({
      kind: "choose",
      runs: [run(2), run(3)],
      mine: true,
    });
  });

  it("offers every run in progress, saying none is theirs, when the caller drives none", () => {
    expect(driverRunChoice([], [run(1)])).toEqual({ kind: "choose", runs: [run(1)], mine: false });
  });

  it("has nothing to open when no run is in progress", () => {
    expect(driverRunChoice([], [])).toEqual({ kind: "none" });
  });
});
