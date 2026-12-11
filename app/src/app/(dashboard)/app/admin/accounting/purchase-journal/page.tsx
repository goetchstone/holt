// /app/src/app/(dashboard)/app/admin/accounting/purchase-journal/page.tsx
//
// The purchase journal: deliveries (receiving logs) waiting for their vendor
// invoice, and the journal those invoices wrote, by invoice date
// (docs/domains/purchasing.md "The purchase journal"). "View accounting", as
// Journal Entries is. Entering an invoice takes "Write purchase orders" and
// "View cost", as its route does; posting takes "Post journals".

import { requirePage } from "@/lib/auth/requirePage";
import { VIEW_COST } from "@/lib/auth/costVisibility";
import { PurchaseJournalView } from "./PurchaseJournalView";

export default async function PurchaseJournalPage() {
  const { holds } = await requirePage(undefined, {
    permission: "accounting.read",
    also: ["purchasing.write", VIEW_COST, "accounting.post"],
  });
  return (
    <PurchaseJournalView
      canEnterInvoice={holds["purchasing.write"] && holds[VIEW_COST]}
      canPost={holds["accounting.post"]}
    />
  );
}
