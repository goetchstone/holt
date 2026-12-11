// /app/__tests__/importCycles.test.ts
//
// No module in src imports itself back, directly or through others. A cycle
// works until one of its modules uses the other's export while loading; then
// the value is undefined, and only for whichever module happened to load
// first. paymentService and giftCardLines were one, with a comment saying it
// was safe.
//
// A lazy `await import()` can close a cycle on purpose: the module loads only
// when the code runs, never while the importer loads. Each one that does is in
// LAZY with its reason. Reaching for a lazy import to get past this test is
// the cycle with a comment on it: move the shared code down a level instead,
// as lib/payments/stalePendingSweep.ts does. A LAZY entry that no longer closes
// a cycle fails too, so the list stays true.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

const APP = join(__dirname, "..");
const SRC = join(APP, "src");

const LAZY: Record<string, string> = {
  "src/lib/logger.ts -> src/lib/errorRecorder.ts":
    "every module logs, and the recorder needs Prisma: loading the logger must never load Prisma",
  "src/lib/opsAlert.ts -> src/lib/email/queue.ts":
    "opsAlert's pure helpers are used in the browser; the email queue is server-only",
};

const STATIC_IMPORT =
  /^\s*(?:import|export)\s+(?!type\b)([^;]*?)\s+from\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']/gm;
const LAZY_IMPORT = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

function resolve(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = normalize(join(dirname(from), spec));
  else return null;
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** `import { type A, type B }` loads nothing at runtime. */
function onlyTypes(names: string): boolean {
  const list = names.trim();
  if (!list.startsWith("{")) return false;
  return list
    .replace(/[{}]/g, "")
    .split(",")
    .map((n) => n.trim())
    .every((n) => n === "" || n.startsWith("type "));
}

interface Edge {
  to: string;
  lazy: boolean;
}

function buildGraph(): Map<string, Edge[]> {
  const graph = new Map<string, Edge[]>();
  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, "utf8");
    const edges: Edge[] = [];
    for (const m of text.matchAll(STATIC_IMPORT)) {
      if (m[1] !== undefined && onlyTypes(m[1])) continue;
      const to = resolve(file, m[2] ?? m[3]);
      if (to) edges.push({ to, lazy: false });
    }
    for (const m of text.matchAll(LAZY_IMPORT)) {
      const to = resolve(file, m[1]);
      if (to) edges.push({ to, lazy: true });
    }
    graph.set(file, edges);
  }
  return graph;
}

/** Strongly connected components with more than one file: the cycles. */
function cycles(graph: Map<string, Edge[]>, withLazy: boolean): string[][] {
  let next = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const groups: string[][] = [];

  const visit = (v: string): void => {
    index.set(v, next);
    low.set(v, next);
    next++;
    stack.push(v);
    onStack.add(v);
    for (const { to, lazy } of graph.get(v) ?? []) {
      if (lazy && !withLazy) continue;
      if (!index.has(to)) {
        visit(to);
        low.set(v, Math.min(low.get(v)!, low.get(to)!));
      } else if (onStack.has(to)) {
        low.set(v, Math.min(low.get(v)!, index.get(to)!));
      }
    }
    if (low.get(v) === index.get(v)) {
      const group: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        group.push(w);
      } while (w !== v);
      if (group.length > 1) groups.push(group);
    }
  };

  for (const v of graph.keys()) if (!index.has(v)) visit(v);
  return groups;
}

const rel = (path: string) => relative(APP, path);

describe("import cycles", () => {
  const graph = buildGraph();

  it("has none among the modules src loads as it starts", () => {
    const found = cycles(graph, false).map((group) => group.map(rel).sort().join(" <-> "));
    expect(found).toEqual([]);
  });

  it("closes a cycle with a lazy import only where LAZY gives the reason", () => {
    const groupOf = new Map<string, number>();
    cycles(graph, true).forEach((group, i) => group.forEach((file) => groupOf.set(file, i)));
    const closing = new Set<string>();
    for (const [from, edges] of graph) {
      for (const { to, lazy } of edges) {
        if (lazy && groupOf.has(from) && groupOf.get(from) === groupOf.get(to)) {
          closing.add(`${rel(from)} -> ${rel(to)}`);
        }
      }
    }
    const unexplained = [...closing].filter((edge) => !(edge in LAZY));
    const stale = Object.keys(LAZY).filter((edge) => !closing.has(edge));
    expect({ unexplained, stale }).toEqual({ unexplained: [], stale: [] });
  });
});
