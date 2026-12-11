// /app/__tests__/roundingHome.test.ts
//
// An amount is rounded to cents in one place, round2 in lib/money.ts, which
// rounds a half cent the way Postgres does. Each local copy of
// `Math.round(n * 100) / 100` looked harmless in its own diff, and copies had
// spread across most domains beside a money.ts that said it had ended them,
// every one taking 1.005 to 1.00 where the database stores 1.01.
//
// This fails on a new copy anywhere in src or the seed. Call round2 instead.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const APP = join(__dirname, "..");
const ROOTS = ["src", "prisma/seed"];
const HOME = "src/lib/money.ts";

const COPIES: Record<string, RegExp> = {
  "a local round2": /\b(function|const|let)\s+round2\b/,
  "rounding to cents by hand": /Math\.round\([^;]*\*\s*100\s*\)\s*\/\s*100(?![\d.])/,
  "rounding to cents through toFixed": /(Number|parseFloat)\([^;()]*\.toFixed\(2\)\s*\)/,
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

function findCopies(): string[] {
  const found: string[] = [];
  for (const root of ROOTS) {
    for (const path of sourceFiles(join(APP, root))) {
      const file = relative(APP, path);
      if (file === HOME) continue;
      readFileSync(path, "utf8")
        .split("\n")
        .forEach((line, i) => {
          for (const [what, pattern] of Object.entries(COPIES)) {
            if (pattern.test(line)) found.push(`${file}:${i + 1} ${what}: ${line.trim()}`);
          }
        });
    }
  }
  return found;
}

describe("money is rounded in one place", () => {
  it("has no rounding copy outside lib/money.ts", () => {
    expect(findCopies()).toEqual([]);
  });

  it("still finds round2 in lib/money.ts", () => {
    expect(readFileSync(join(APP, HOME), "utf8")).toMatch(/export function round2\(/);
  });
});
