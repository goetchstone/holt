// /app/__tests__/commentDrift.test.ts
//
// Comments say why, and point to where a live fact is kept; they never copy the
// fact. A comment that states progress or history goes false when other code
// changes and nothing updates it, and people and agents read it as true. An
// outside review read two such comments here as fact, and both were wrong: a
// route count that had shrunk to almost nothing, and an enum value marked
// unbuilt that had been built.
//
// It also checks that what a comment points to exists: a runbook path, a
// migration's name. A pointer that resolves nowhere is a copy of a fact that
// moved.
//
// This flags the shapes that rot. A line that matches and is not history goes
// in ACCEPTED with its reason; an ACCEPTED entry that no longer matches fails
// too, so the list cannot go stale.
//
// Migrations are not scanned: a migration's SQL comments describe that one
// change, on the day it ran.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const APP = join(__dirname, "..");

const ROOTS = ["src", "__tests__", "prisma/seed"];
const FILES_ALSO = ["prisma/schema.prisma"];

/**
 * Shapes of comment text that goes false or is only history. `sourceOnly`
 * shapes skip __tests__, where a date in a comment usually describes the
 * test's own data.
 */
const DRIFT: Record<string, { pattern: RegExp; why: string; sourceOnly?: boolean }> = {
  progressCount: {
    pattern: /\b\d+ of \d+ (API |api )?(routes|files|models|pages|callers|sites)\b/,
    why: "a count of how far a sweep got; point at the ratchet that holds it",
  },
  notYet: {
    pattern: /NOT YET|[Nn]ot yet (implemented|wired|enforced|built|supported|shipped|run)/,
    why: "true until someone builds it; say what refuses it, or point at the ROADMAP item",
  },
  datedState: {
    pattern: /([Uu]ntil|[Ss]ince|[Bb]efore|[Aa]s of) 20\d{2}-\d{2}-\d{2}/,
    why: "history; keep the lesson, git and DECISIONS keep the date",
  },
  datedChange: {
    pattern:
      /([Aa]dded|[Ii]ntroduced|[Cc]hanged|[Rr]enamed|[Rr]emoved|[Mm]oved|FIXED|REMOVED|ADDED) (on |in )?20\d{2}-\d{2}-\d{2}/,
    why: "a changelog line; git keeps it",
  },
  planLabel: {
    // "ledger plan phase N" is a pointer, not a label: docs/domains/inventory.md,
    // "Roadmap: stock as a ledger of movements", numbers its items.
    pattern: /(?<![Ll]edger plan )\b([Ss]lice|[Ss]tage|[Pp]hase) \d+(\.\d+)*\b/,
    why: "a planning label nobody can look up; say what it means or point at the runbook",
  },
  originLine: {
    pattern: /Origin: owner/,
    why: "provenance belongs in docs/DECISIONS.md; cite the entry",
  },
  forNow: {
    // "what it sells for now" is a price, not a state.
    pattern: /(?<!sells? )\b[Ff]or now\b/,
    why: "a state that ends without anyone editing the comment; say what holds, or point at the ROADMAP item",
  },
  wasUntil: {
    pattern: /\b[Ww]as `?[A-Za-z_.]+`? until\b/,
    why: "a rename's history; git keeps it",
  },
  datedComment: {
    pattern: /\b20\d{2}-\d{2}-\d{2}\b/,
    why: "a date in a source comment is history or provenance; keep the lesson, cite DECISIONS",
    sourceOnly: true,
  },
};

/**
 * `file | the comment line, trimmed` -> why it is not history. Keyed by the
 * line itself, so accepting one line never hides a new one beside it.
 */
const ACCEPTED: Record<string, string> = {
  "src/instrumentation.ts | //      only .next/, node_modules/ and prisma/ (see Dockerfile stage 3): there":
    "A Docker build stage, not a planning label.",
  'src/lib/mailchimpSyncRun.ts | // Phase 1: campaigns (runs for "all" and "campaigns")':
    "The sync's own steps, chosen by its `phase` argument.",
  "src/lib/mailchimpSyncRun.ts | // Phase 2: metrics": "The sync's own steps.",
  "src/lib/mailchimpSyncRun.ts | // Phase 3: activity": "The sync's own steps.",
  "src/lib/mailchimpSyncRun.ts | // Phase 4: lead ingestion": "The sync's own steps.",
  "__tests__/integration/tradingDay.integration.test.ts | // Post it: the day is not closed until somebody does, and stage 14 reads":
    "A numbered stage of this test's trading-day scenario.",
  "src/lib/pricing/simblistCsvOrderParser.ts | //   Simblist Group,MAISON ZOE FORD,PON00001,2027-01-15,...,615.60,...":
    "A cell of the sample file the parser reads.",
  "src/lib/reports/businessDay.ts | //   sold 2026-08-08 14:00 Eastern -> stored 18:00Z 08-08 -> reported 08-08  ok":
    "A worked example of the time-zone bug.",
  "src/lib/reports/businessDay.ts | //   sold 2026-08-08 20:00 Eastern -> stored 00:00Z 08-09 -> reported 08-09  WRONG":
    "A worked example of the time-zone bug.",
  "src/lib/runServiceCaseSheetImport.ts | //      Timestamp=2026-12-31 but real first comment Jan 2026).":
    "An example of a mistyped cell the import must handle.",
  "src/lib/sms/twilio.ts | // POST /2010-04-01/Accounts/{sid}/Messages.json, form-encoded, HTTP Basic.":
    "Twilio's API version, part of the path.",
  "src/lib/stripe.ts | // payment_intent.succeeded) before bumping. The pinned 2026-08-26.dahlia":
    "The pinned Stripe API version the code sends.",
  "src/pages/api/axper/traffic/index.ts | /** A real calendar day written as YYYY-MM-DD (so 2026-02-30 is refused). */":
    "An example of a date the parser must refuse.",
};

const COMMENT = /^\s*(\/\/|\/\*|\*)/;

function walk(dir: string): string[] {
  const abs = join(APP, dir);
  if (!statSync(abs, { throwIfNoEntry: false })) return [];
  return readdirSync(abs).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (statSync(join(APP, path)).isDirectory()) return walk(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

interface Hit {
  where: string;
  keys: string[];
}

/** Every flagged comment line, by `file | text`. */
function scan(): Map<string, Hit> {
  const self = relative(APP, __filename);
  const found = new Map<string, Hit>();
  for (const file of [...ROOTS.flatMap(walk), ...FILES_ALSO]) {
    if (file === self) continue;
    readFileSync(join(APP, file), "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (!COMMENT.test(line)) return;
        const keys = Object.entries(DRIFT)
          .filter(([, d]) => !(d.sourceOnly && file.startsWith("__tests__/")))
          .filter(([, d]) => d.pattern.test(line))
          .map(([key]) => key);
        if (keys.length) found.set(`${file} | ${line.trim()}`, { where: `${file}:${i + 1}`, keys });
      });
  }
  return found;
}

const REPO = join(APP, "..");
const MIGRATIONS = readdirSync(join(APP, "prisma", "migrations"));

/** `file | ref` -> why it may cite something that does not exist. */
const DEAD_OK: Record<string, string> = {
  "__tests__/integration/serviceCaseInitialNoteBackfill.integration.test.ts | 20260527b_backfill_service_case_initial_note_dates":
    "The test is quarantined because this migration was lost in the port; ROADMAP tracks restoring or deleting it.",
};

/** `file:line ref` for each runbook path or migration name a comment cites and nothing holds. */
function deadPointers(): string[] {
  const dead: string[] = [];
  for (const file of [...ROOTS.flatMap(walk), ...FILES_ALSO]) {
    readFileSync(join(APP, file), "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (!COMMENT.test(line)) return;
        for (const doc of line.match(/docs\/[\w/.-]+\.md/g) ?? []) {
          if (!existsSync(join(REPO, doc))) dead.push(`${file}:${i + 1} ${doc}`);
        }
        // A migration's folder name, or the start of one ("20261030140000_stock_").
        for (const name of line.match(/\b20\d{6}\d*[a-z]?_[a-z0-9_]+/g) ?? []) {
          if (MIGRATIONS.some((m) => m.startsWith(name)) || `${file} | ${name}` in DEAD_OK)
            continue;
          dead.push(`${file}:${i + 1} ${name}`);
        }
      });
  }
  return dead;
}

describe("comments carry no progress or history", () => {
  const found = scan();

  it("finds no drift-prone comment outside the accepted list", () => {
    const report = [...found]
      .filter(([id]) => !(id in ACCEPTED))
      .map(([id, { where, keys }]) => {
        const why = keys.map((k) => DRIFT[k].why).join("; ");
        return `${where} ${id.slice(id.indexOf(" | ") + 3)}\n    (${why})`;
      });
    expect(report).toEqual([]);
  });

  it("has a reason for every accepted line", () => {
    expect(Object.entries(ACCEPTED).filter(([, why]) => !why.trim())).toEqual([]);
  });

  it("drops an accepted entry once its line is gone", () => {
    expect(Object.keys(ACCEPTED).filter((id) => !found.has(id))).toEqual([]);
  });

  it("points only at runbooks and migrations that exist", () => {
    expect(deadPointers()).toEqual([]);
    expect(Object.entries(DEAD_OK).filter(([, why]) => !why.trim())).toEqual([]);
  });

  it("can see the shapes it guards against", () => {
    const flagged = (text: string) =>
      Object.values(DRIFT).some(({ pattern }) => pattern.test(text));
    expect(flagged("334 of 335 API routes still gate on the enum")).toBe(true);
    expect(flagged("DELIVERED // NOT YET IMPLEMENTED")).toBe(true);
    expect(flagged("Until 2026-11-21 this matched only one shape")).toBe(true);
    expect(flagged("Slice 6.14 back-relation")).toBe(true);
    expect(flagged("Phase 6.8 sales window")).toBe(true);
    expect(flagged("2026-05-15: REMOVED the second pass")).toBe(true);
    expect(flagged("a fixed window that expires at its end")).toBe(false);
  });
});
