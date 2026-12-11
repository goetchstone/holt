// /app/__tests__/lib/upboardCompaction.test.ts
// The up-board's compaction rule and id parsing, apart from the database.

import { parseId, planCompaction } from "@/lib/upboard";

const slot = (
  id: number,
  position: number,
  status: "UP" | "AVAILABLE" | "ON_BREAK" | "WITH_CUSTOMER",
) => ({
  id,
  position,
  status,
});

describe("planCompaction", () => {
  it("changes nothing on a tidy board", () => {
    expect(planCompaction([slot(1, 1, "UP"), slot(2, 2, "AVAILABLE")])).toEqual([]);
  });

  it("closes gaps in position order", () => {
    expect(planCompaction([slot(1, 2, "UP"), slot(2, 5, "AVAILABLE")])).toEqual([
      { id: 1, position: 1 },
      { id: 2, position: 2 },
    ]);
  });

  it("promotes the first AVAILABLE when nobody is UP, passing people who are busy", () => {
    expect(
      planCompaction([
        slot(1, 1, "WITH_CUSTOMER"),
        slot(2, 2, "ON_BREAK"),
        slot(3, 3, "AVAILABLE"),
        slot(4, 4, "AVAILABLE"),
      ]),
    ).toEqual([{ id: 3, status: "UP" }]);
  });

  it("keeps one UP: an AVAILABLE ahead of the UP is not promoted, and a second UP steps down", () => {
    expect(planCompaction([slot(1, 1, "AVAILABLE"), slot(2, 2, "UP"), slot(3, 3, "UP")])).toEqual([
      { id: 3, status: "AVAILABLE" },
    ]);
  });

  it("promotes nobody when nobody is free", () => {
    expect(planCompaction([slot(1, 1, "WITH_CUSTOMER"), slot(2, 3, "ON_BREAK")])).toEqual([
      { id: 2, position: 2 },
    ]);
  });
});

describe("parseId", () => {
  it.each([
    [7, 7],
    ["7", 7],
    [" 12 ", 12],
  ])("reads %p as %p", (raw, id) => expect(parseId(raw)).toBe(id));

  it.each([0, -1, 1.5, "abc", "", "1e3x", null, undefined, {}, Number.MAX_SAFE_INTEGER + 1])(
    "refuses %p",
    (raw) => expect(parseId(raw)).toBeNull(),
  );
});
