// /app/src/lib/fulfilment/driverRun.ts
//
// Which of today's in-progress runs the driver's screen opens. It never guesses:
// one run driven by the signed-in staff member opens; otherwise the driver chooses.

export type DriverRunChoice<R> =
  { kind: "open"; run: R } | { kind: "choose"; runs: R[]; mine: boolean } | { kind: "none" };

/**
 * `mine` are today's in-progress runs the caller drives, `all` every one today.
 * Several of the caller's own: choose among those. None of theirs: choose among
 * all of them, saying none is theirs.
 */
export function driverRunChoice<R>(mine: R[], all: R[]): DriverRunChoice<R> {
  if (mine.length === 1) return { kind: "open", run: mine[0] };
  if (mine.length > 1) return { kind: "choose", runs: mine, mine: true };
  if (all.length > 0) return { kind: "choose", runs: all, mine: false };
  return { kind: "none" };
}
