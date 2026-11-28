"use client";

// /app/src/app/(dashboard)/app/purchasing/orders/[id]/EdiPanel.tsx
//
// EDI on a purchase order's page (docs/domains/edi.md): write the PO as a file
// for its vendor, read the vendor's file back in, and see every document
// exchanged about it.
//
// Shown only when the store and this PO's vendor both have an EDI identity, or
// something has already been exchanged: a store that doesn't trade by EDI sees
// nothing here.
//
// The file itself travels however the store and the vendor agreed. Holt writes
// it and reads theirs; it does not send or fetch.

import { useCallback, useEffect, useRef, useState } from "react";
import axios from "axios";
import { format } from "date-fns";
import { toast } from "react-toastify";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getErrorMessage } from "@/lib/toastError";
import {
  EDI_MAX_CHARS,
  ediDocumentName,
  ediReceiptWords,
  type EdiDocumentRow,
  type InboundApplied,
  type InboundPreview,
  type PurchaseOrderEdi,
} from "@/lib/edi/ediShared";

/** Have the browser save a kept file. The route answers it as a download, so the page stays. */
function saveFile(href: string): void {
  const link = document.createElement("a");
  link.href = href;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** What a document's row says of where it stands. */
function standing(document: EdiDocumentRow): string {
  if (document.direction === "INBOUND") return "Read from the vendor's file";
  if (document.receivedAt) {
    return `Their system: ${ediReceiptWords(document.receivedAs)}, ${format(new Date(document.receivedAt), "PP")}`;
  }
  // A receipt is not itself answered with a receipt.
  return document.transactionSet === "997"
    ? "To send back to the vendor"
    : "No receipt from their system yet";
}

function Preview({
  preview,
  busy,
  onApply,
  onCancel,
}: Readonly<{
  preview: InboundPreview;
  busy: boolean;
  onApply: () => void;
  onCancel: () => void;
}>) {
  const applies = preview.problems.length === 0 && preview.items.some((item) => item.willDo);
  return (
    <div className="space-y-3 rounded-lg border border-brand-blue/30 bg-brand-stripe p-4">
      <p className="text-sm font-semibold text-brand-blue">
        {preview.vendor ? `From ${preview.vendor.name}` : "The vendor's file"}
        {preview.vendor && preview.test ? " (a test file)" : ""}
      </p>
      {preview.problems.map((problem) => (
        <p key={problem} className="text-sm text-red-700">
          {problem}
        </p>
      ))}
      {preview.items.map((item, index) => (
        // A file can hold the same answer twice; its place in the file is its key.
        <div key={index} className="space-y-1 text-sm">
          {item.says.map((line) => (
            <p key={line} className="text-brand-black">
              {line}
            </p>
          ))}
          {item.willDo && <p className="font-medium text-brand-blue">{item.willDo}</p>}
          {item.problem && <p className="text-amber-700">{item.problem}</p>}
        </div>
      ))}
      <div className="flex flex-wrap gap-3">
        <Button onClick={onApply} disabled={!applies || busy}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {busy ? "Applying..." : "Apply it"}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={busy}>
          {applies ? "Don't apply" : "Close"}
        </Button>
      </div>
    </div>
  );
}

export function EdiPanel({
  poId,
  canWrite,
  canAcknowledge,
  sendable,
  onApplied,
}: Readonly<{
  poId: number;
  /** "Write purchase orders": may write the PO as a file. */
  canWrite: boolean;
  /** May record a vendor's acknowledgment: may read a vendor's file in. */
  canAcknowledge: boolean;
  /** The PO is one that is sent to a vendor: not cancelled, not a return. */
  sendable: boolean;
  /** A file changed the PO: show it as it is now. */
  onApplied: () => void;
}>) {
  const [edi, setEdi] = useState<PurchaseOrderEdi | null>(null);
  const [busy, setBusy] = useState<"writing" | "reading" | "applying" | null>(null);
  const [fileText, setFileText] = useState<string | null>(null);
  const [preview, setPreview] = useState<InboundPreview | null>(null);
  const [receiptId, setReceiptId] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const url = `/api/purchasing/orders/${poId}/edi`;

  useEffect(() => {
    let current = true;
    axios
      .get<PurchaseOrderEdi>(url)
      .then((res) => {
        if (current) setEdi(res.data);
      })
      .catch(() => {
        // The rest of the page works without it; nothing is shown.
        if (current) setEdi(null);
      });
    return () => {
      current = false;
    };
  }, [url]);

  /** Read it again after something here changed it. */
  const reload = useCallback(async () => {
    try {
      setEdi((await axios.get<PurchaseOrderEdi>(url)).data);
    } catch {
      // What is shown stays; the next visit reads it afresh.
    }
  }, [url]);

  if (!edi || (edi.setupProblem && edi.documents.length === 0)) return null;

  const write = async () => {
    setBusy("writing");
    try {
      const res = await axios.post<{ id: number; filename: string }>(
        `/api/purchasing/orders/${poId}/edi`,
      );
      toast.success(`${res.data.filename} written. Send it to the vendor the way you've agreed.`);
      saveFile(`/api/purchasing/edi/${res.data.id}`);
      await reload();
    } catch (err) {
      toast.error(getErrorMessage(err, "The EDI file could not be written."));
    } finally {
      setBusy(null);
    }
  };

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > EDI_MAX_CHARS) {
      toast.error("That file is larger than one EDI exchange should be.");
      return;
    }
    setBusy("reading");
    setReceiptId(null);
    try {
      const content = await file.text();
      const res = await axios.post<InboundPreview>("/api/purchasing/edi/inbound", { content });
      setFileText(content);
      setPreview(res.data);
    } catch (err) {
      toast.error(getErrorMessage(err, "The file could not be read."));
    } finally {
      setBusy(null);
      // The same file can be chosen again after a fix.
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const apply = async () => {
    if (!fileText) return;
    setBusy("applying");
    try {
      const res = await axios.post<InboundApplied>("/api/purchasing/edi/inbound", {
        content: fileText,
        apply: true,
      });
      toast.success("The vendor's file was applied.");
      setReceiptId(res.data.receiptDocumentId);
      setPreview(null);
      setFileText(null);
      await reload();
      onApplied();
    } catch (err) {
      toast.error(getErrorMessage(err, "The file was not applied."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      aria-label="EDI"
      className="mb-6 space-y-4 rounded-lg border border-brand-gray/20 bg-white p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-brand-blue">EDI</h2>
          {edi.setupProblem ? (
            <p className="text-sm text-amber-700">{edi.setupProblem}</p>
          ) : (
            <p className="text-xs text-brand-gray">
              {edi.test
                ? "This vendor is not set to Live: files written for it are marked as test files."
                : "This vendor is Live: files written for it are real orders."}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {canWrite && sendable && !edi.setupProblem && (
            <Button variant="secondary" onClick={() => void write()} disabled={busy !== null}>
              {busy === "writing" && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Write as an EDI file (850)
            </Button>
          )}
          {canAcknowledge && (
            <>
              <input
                ref={fileInput}
                type="file"
                accept=".edi,.x12,.txt,text/plain"
                className="hidden"
                aria-label="A file from the vendor"
                onChange={(e) => void readFile(e.target.files?.[0])}
              />
              <Button
                variant="secondary"
                onClick={() => fileInput.current?.click()}
                disabled={busy !== null}
              >
                {busy === "reading" && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                )}
                Read a file from the vendor
              </Button>
            </>
          )}
        </div>
      </div>

      {preview && (
        <Preview
          preview={preview}
          busy={busy === "applying"}
          onApply={() => void apply()}
          onCancel={() => {
            setPreview(null);
            setFileText(null);
          }}
        />
      )}

      {receiptId !== null && (
        <p className="text-sm text-brand-black">
          A receipt for their file was written.{" "}
          <a href={`/api/purchasing/edi/${receiptId}`} className="text-brand-blue underline">
            Save the receipt (997)
          </a>{" "}
          and send it back the way you send them files.
        </p>
      )}

      {edi.documents.length > 0 && (
        <table className="w-full text-left text-sm">
          <thead className="text-xs uppercase text-brand-gray">
            <tr>
              <th className="py-1 pr-3 font-medium">Document</th>
              <th className="py-1 pr-3 font-medium">File no.</th>
              <th className="py-1 pr-3 font-medium">When</th>
              <th className="py-1 pr-3 font-medium">Where it stands</th>
              <th className="py-1 font-medium">
                <span className="sr-only">Save</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {edi.documents.map((document) => (
              <tr key={document.id} className="border-t border-brand-gray/10">
                <td className="py-2 pr-3">
                  {ediDocumentName(document.transactionSet)}
                  <span className="block text-xs text-brand-gray">
                    {document.direction === "OUTBOUND" ? "To the vendor" : "From the vendor"}
                    {document.test ? " · test" : ""}
                  </span>
                </td>
                <td className="py-2 pr-3">{document.controlNumber}</td>
                <td className="py-2 pr-3">
                  {format(new Date(document.created), "PP p")}
                  {document.createdBy && (
                    <span className="block text-xs text-brand-gray">{document.createdBy}</span>
                  )}
                </td>
                <td className="py-2 pr-3">
                  {standing(document)}
                  {/* What the vendor said stays here after their file is applied. */}
                  {document.says.map((line) => (
                    <span key={line} className="block text-xs text-brand-gray">
                      {line}
                    </span>
                  ))}
                </td>
                <td className="py-2 text-right">
                  <a
                    href={`/api/purchasing/edi/${document.id}`}
                    className="text-brand-blue underline"
                  >
                    Save
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
