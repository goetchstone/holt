// /app/src/app/(dashboard)/app/warehouse/awaiting-delivery/page.tsx
//
// Awaiting delivery (orders not yet delivered or collected: age, balance, linked
// PO status) -- App Router port. "Transfer stock" (inventory.transfer), the key
// of its data route and of its sibling Outbound and the other warehouse
// dashboards. Reads the shared /api/warehouse/awaiting-delivery REST endpoint.
// Chrome from the (dashboard) layout.

import { requirePage } from "@/lib/auth/requirePage";
import { AwaitingDeliveryView } from "./AwaitingDeliveryView";

export default async function AwaitingDeliveryPage() {
  await requirePage(undefined, { permission: "inventory.transfer" });
  return <AwaitingDeliveryView />;
}
