"use client";

// /app/src/components/report/ReportTable.tsx
//
// Generic sortable data table with CSV export. Columns define their own
// formatters so the exported CSV always matches what's shown on screen.
// Client component (interactive sort + CSV export) — usable from both the
// Pages Router and App Router server components.

import { useState, useCallback, useMemo } from "react";
import Papa from "papaparse";
import { neutraliseRow } from "@/lib/csv";

export interface ReportColumn<T> {
  key: keyof T | string;
  label: string;
  // Formats the value for display. If omitted, raw value is shown.
  format?: (row: T) => string | number | null;
  // Renders JSX in the cell (takes priority over format for display, not CSV).
  // Use for links, badges, or other interactive content.
  render?: (row: T) => React.ReactNode;
  // Overrides format for CSV export only (e.g. unformatted numbers for Excel)
  csvFormat?: (row: T) => string | number | null;
  sortable?: boolean;
  align?: "left" | "right" | "center";
  className?: string;
}

interface ReportTableProps<T> {
  columns: ReportColumn<T>[];
  rows: T[];
  // Row to display at the bottom as a totals/summary row
  totalsRow?: Partial<Record<string, string | number>>;
  exportFilename?: string;
  emptyMessage?: string;
  // Maximum rows to show before paginating (default: no limit)
  pageSize?: number;
  getRowKey: (row: T, index: number) => string | number;
}

type SortDir = "asc" | "desc";
const ARIA_SORT = { asc: "ascending", desc: "descending" } as const;

function getDisplayValue<T>(row: T, col: ReportColumn<T>): string | number | null {
  if (col.format) return col.format(row);
  const v = (row as Record<string, unknown>)[col.key as string];
  if (v == null) return null;
  return v as string | number;
}

// For sorting, prefer the raw row value over the formatted display string.
// This ensures numeric columns sort by value, not by "$1,234,567" as a string.
function getSortValue<T>(row: T, col: ReportColumn<T>): string | number | null {
  const raw = (row as Record<string, unknown>)[col.key as string];
  if (raw != null && (typeof raw === "number" || typeof raw === "string")) {
    return raw as string | number;
  }
  return getDisplayValue(row, col);
}

export function ReportTable<T>({
  columns,
  rows,
  totalsRow,
  exportFilename = "report",
  emptyMessage = "No data for this period.",
  pageSize,
  getRowKey,
}: ReportTableProps<T>) {
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [page, setPage] = useState(0);

  const handleSort = useCallback(
    (key: string) => {
      if (sortKey === key) {
        setSortDir((d) => (d === "asc" ? "desc" : "asc"));
      } else {
        setSortKey(key);
        setSortDir("desc");
      }
      setPage(0);
    },
    [sortKey],
  );

  const sorted = useMemo(() => {
    const col = sortKey ? columns.find((c) => c.key === sortKey) : undefined;
    if (!col) return rows;
    return [...rows].sort((a, b) => {
      const av = getSortValue(a, col);
      const bv = getSortValue(b, col);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      const cmp =
        typeof av === "number" && typeof bv === "number"
          ? av - bv
          : String(av).localeCompare(String(bv));
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [rows, columns, sortKey, sortDir]);

  const totalPages = pageSize ? Math.ceil(sorted.length / pageSize) : 1;
  const visible = pageSize ? sorted.slice(page * pageSize, (page + 1) * pageSize) : sorted;

  function handleExport() {
    const csvRows = rows.map((row) => {
      const out: Record<string, string | number | null> = {};
      for (const col of columns) {
        const val = col.csvFormat ? col.csvFormat(row) : getDisplayValue(row, col);
        out[col.label] = val ?? "";
      }
      return out;
    });
    const csv = Papa.unparse(csvRows.map(neutraliseRow));
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${exportFilename}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-3">
      {/* Export button */}
      <div className="flex justify-end">
        <button
          onClick={handleExport}
          disabled={rows.length === 0}
          className="text-xs font-semibold text-brand-blue border border-brand-blue/40 rounded-lg px-3 py-2 hover:bg-brand-blue hover:text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed min-h-[36px] font-sans"
        >
          Export CSV
        </button>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-brand-gray/15 bg-white">
        <table className="w-full text-sm font-sans">
          <thead>
            <tr className="border-b border-brand-gray/15 bg-brand-linen">
              {columns.map((col) => (
                <th
                  key={col.key as string}
                  onClick={col.sortable !== false ? () => handleSort(col.key as string) : undefined}
                  onKeyDown={
                    col.sortable !== false
                      ? (e) => {
                          if (e.key !== "Enter" && e.key !== " ") return;
                          e.preventDefault();
                          handleSort(col.key as string);
                        }
                      : undefined
                  }
                  tabIndex={col.sortable !== false ? 0 : undefined}
                  aria-sort={sortKey === col.key ? ARIA_SORT[sortDir] : undefined}
                  className={[
                    "px-4 py-3 text-xs font-semibold text-brand-gray uppercase tracking-wider whitespace-nowrap",
                    col.align === "right"
                      ? "text-right"
                      : col.align === "center"
                        ? "text-center"
                        : "text-left",
                    col.sortable !== false
                      ? "cursor-pointer select-none hover:text-brand-blue"
                      : "",
                    col.className ?? "",
                  ].join(" ")}
                >
                  {col.label}
                  {sortKey === col.key && (
                    <span className="ml-1 text-brand-blue">{sortDir === "asc" ? "↑" : "↓"}</span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length}
                  className="px-4 py-10 text-center text-brand-gray text-sm"
                >
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              visible.map((row, i) => (
                <tr
                  key={getRowKey(row, i)}
                  className={i % 2 === 0 ? "bg-white" : "bg-brand-stripe"}
                >
                  {columns.map((col) => {
                    const rendered = col.render ? col.render(row) : null;
                    const val = rendered ?? getDisplayValue(row, col);
                    return (
                      <td
                        key={col.key as string}
                        className={[
                          "px-4 py-3 text-brand-black whitespace-nowrap",
                          col.align === "right"
                            ? "text-right"
                            : col.align === "center"
                              ? "text-center"
                              : "text-left",
                          col.className ?? "",
                        ].join(" ")}
                      >
                        {val ?? <span className="text-brand-gray/50">—</span>}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
            {totalsRow && visible.length > 0 && (
              <tr className="border-t-2 border-brand-gray/20 bg-brand-linen font-semibold">
                {columns.map((col) => {
                  const val = totalsRow[col.key as string];
                  return (
                    <td
                      key={col.key as string}
                      className={[
                        "px-4 py-3 text-brand-black whitespace-nowrap",
                        col.align === "right"
                          ? "text-right"
                          : col.align === "center"
                            ? "text-center"
                            : "text-left",
                      ].join(" ")}
                    >
                      {val ?? ""}
                    </td>
                  );
                })}
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-brand-gray font-sans">
          <span>
            {page * (pageSize ?? rows.length) + 1}–
            {Math.min((page + 1) * (pageSize ?? rows.length), rows.length)} of {rows.length}
          </span>
          <div className="flex gap-2">
            <button
              onClick={() => setPage((p) => p - 1)}
              disabled={page === 0}
              className="px-3 py-1.5 border border-brand-gray/30 rounded-lg disabled:opacity-40 hover:border-brand-blue min-h-[36px]"
            >
              Prev
            </button>
            <button
              onClick={() => setPage((p) => p + 1)}
              disabled={page >= totalPages - 1}
              className="px-3 py-1.5 border border-brand-gray/30 rounded-lg disabled:opacity-40 hover:border-brand-blue min-h-[36px]"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
