// /app/src/app/(dashboard)/app/admin/email/EmailQueueView.tsx
//
// Admin view of the transactional email queue: SMTP-configured status, per-status
// counts, a "Process now" drain button, and the recent rows with their last
// error. Client component over /api/admin/email-queue + /api/automations/email-queue.
//
// Reference implementation for the design system: PageHeader + Button + Badge,
// no per-page container (the AppShell provides it).

"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "react-toastify";
import { getErrorMessage } from "@/lib/toastError";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge, type BadgeVariant } from "@/components/ui/badge";

type EmailStatus = "PENDING" | "SENT" | "FAILED";

interface QueueRow {
  id: number;
  toAddress: string;
  subject: string;
  templateKey: string | null;
  status: EmailStatus;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  created: string;
}

interface TextRow {
  id: number;
  toPhone: string;
  body: string;
  templateKey: string | null;
  status: EmailStatus;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  created: string;
}

interface TextsData {
  rows: TextRow[];
  counts: Record<string, number>;
  configured: boolean;
}

const dateTimeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const STATUS_VARIANT: Record<EmailStatus, BadgeVariant> = {
  PENDING: "warning",
  SENT: "success",
  FAILED: "danger",
};

export function EmailQueueView() {
  const [rows, setRows] = useState<QueueRow[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [configured, setConfigured] = useState(true);
  const [texts, setTexts] = useState<TextsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/email-queue");
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed to load");
      const data = (await res.json()) as {
        rows: QueueRow[];
        counts: Record<string, number>;
        configured: boolean;
        texts: TextsData;
      };
      setTexts(data.texts);
      setRows(data.rows);
      setCounts(data.counts);
      setConfigured(data.configured);
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to load email queue"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function processNow() {
    setProcessing(true);
    try {
      const res = await fetch("/api/automations/email-queue", { method: "POST" });
      if (!res.ok) throw new Error((await res.json()).error ?? "Could not process");
      const { summary } = (await res.json()) as {
        summary: { sent: number; failed: number; skipped: number };
      };
      if (summary.skipped > 0) toast.info("SMTP isn't configured yet — nothing sent.");
      else toast.success(`Sent ${summary.sent}, failed ${summary.failed}`);
      await load();
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Could not process email queue"));
    } finally {
      setProcessing(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="Email"
        subtitle="Transactional email queue and SMTP status."
        actions={
          <Button type="button" onClick={processNow} disabled={processing}>
            {processing ? "Processing…" : "Process now"}
          </Button>
        }
      />

      {!configured ? (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          SMTP isn&apos;t configured, so emails stay queued (PENDING) and aren&apos;t sent. Add SMTP
          credentials in{" "}
          <Link href="/app/admin/settings/integrations" className="font-medium underline">
            Settings → Integrations
          </Link>{" "}
          (or set the <code>SMTP_*</code> env vars), then Process now.
        </div>
      ) : null}

      <p className="mb-4 text-sm text-brand-gray">
        <span className="text-brand-black">{counts.PENDING ?? 0}</span> pending ·{" "}
        <span className="text-brand-black">{counts.SENT ?? 0}</span> sent ·{" "}
        <span className="text-brand-black">{counts.FAILED ?? 0}</span> failed
      </p>

      {loading ? (
        <p className="text-brand-gray">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-brand-gray">No emails queued yet.</p>
      ) : (
        <div className="overflow-hidden rounded-md border border-black/10 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-brand-stripe text-brand-gray">
              <tr>
                <th className="px-3 py-2 font-medium">To</th>
                <th className="px-3 py-2 font-medium">Subject</th>
                <th className="px-3 py-2 font-medium">Type</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">When</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-black/5 align-top">
                  <td className="px-3 py-2 text-brand-gray">{r.toAddress}</td>
                  <td className="px-3 py-2 text-brand-black">
                    {r.subject}
                    {r.lastError ? (
                      <span className="block text-xs text-red-700">{r.lastError}</span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 text-xs text-brand-gray">{r.templateKey ?? "—"}</td>
                  <td className="px-3 py-2">
                    <Badge variant={STATUS_VARIANT[r.status]}>
                      {r.status}
                      {r.attempts > 1 ? ` (${r.attempts})` : ""}
                    </Badge>
                  </td>
                  <td className="px-3 py-2 text-xs text-brand-gray">
                    {dateTimeFmt.format(new Date(r.sentAt ?? r.created))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {texts && <TextsSection texts={texts} />}
    </div>
  );
}

/** The text queue (GAP-12). SENT only means the provider took it; the phone getting it is apart. */
function TextsSection({ texts }: Readonly<{ texts: TextsData }>) {
  const n = (status: EmailStatus) => texts.counts[status] ?? 0;
  return (
    <section className="mt-10">
      <h2 className="mb-2 text-lg font-semibold text-brand-black">Texts</h2>
      {!texts.configured && (
        <p className="mb-3 rounded-md border border-yellow-300 bg-yellow-50 p-3 text-sm text-yellow-800">
          Texting isn&apos;t set up, so texts stay queued and aren&apos;t sent. Add Twilio in
          Settings → Integrations, then Process now.
        </p>
      )}
      <p className="mb-3 text-sm text-brand-gray">
        {n("PENDING")} pending · {n("SENT")} sent · {n("FAILED")} failed
      </p>
      {texts.rows.length === 0 ? (
        <p className="text-brand-gray">No texts queued yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-black/10 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-brand-stripe text-brand-gray">
              <tr>
                <th className="px-3 py-2 font-medium">To</th>
                <th className="px-3 py-2 font-medium">Text</th>
                <th className="px-3 py-2 font-medium">Type</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">When</th>
              </tr>
            </thead>
            <tbody>
              {texts.rows.map((r) => (
                <tr key={r.id} className="border-t border-black/5 align-top">
                  <td className="whitespace-nowrap px-3 py-2 text-brand-gray">{r.toPhone}</td>
                  <td className="px-3 py-2 text-brand-black">
                    <span className="block max-w-md truncate">{r.body}</span>
                    {r.lastError ? (
                      <span className="block text-xs text-red-700">{r.lastError}</span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 text-xs text-brand-gray">{r.templateKey ?? "—"}</td>
                  <td className="px-3 py-2">
                    <Badge variant={STATUS_VARIANT[r.status]}>
                      {r.deliveredAt ? "DELIVERED" : r.status}
                      {r.attempts > 1 ? ` (${r.attempts})` : ""}
                    </Badge>
                  </td>
                  <td className="px-3 py-2 text-xs text-brand-gray">
                    {dateTimeFmt.format(new Date(r.deliveredAt ?? r.sentAt ?? r.created))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
