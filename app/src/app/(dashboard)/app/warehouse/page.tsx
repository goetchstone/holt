// /app/src/app/(dashboard)/app/warehouse/page.tsx
//
// Warehouse hub -- App Router port of the legacy warehouse/index, on View
// warehouse, gated on the "warehousing" feature module (mirrors the legacy
// withAuth feature). A card shows only to a viewer holding the key of the page
// it opens (lib/auth/hubCards.ts); hrefs are unchanged so existing links keep
// working. Chrome from the (dashboard) layout.

import { requirePage } from "@/lib/auth/requirePage";
import { hubCardKeys, visibleHubCards } from "@/lib/auth/hubCards";
import CardGrid, { type CardGridItem } from "@/components/layout/CardGrid";

const ITEMS: CardGridItem[] = [
  {
    title: "Inbound",
    description: "Purchase orders by expected delivery date. Flag missing ESDs and overdue items.",
    href: "/app/warehouse/inbound",
  },
  {
    title: "Outbound",
    description: "Upcoming deliveries, items needing scheduling, and stock transfers.",
    href: "/app/warehouse/outbound",
  },
  {
    title: "Awaiting Delivery",
    description: "Orders not yet delivered or collected, with their purchase orders and age.",
    href: "/app/warehouse/awaiting-delivery",
  },
  {
    title: "Overview",
    description: "Inventory counts by store and stock location at a glance.",
    href: "/app/warehouse/overview",
  },
  {
    title: "Receiving",
    description: "Confirm received items against purchase orders.",
    href: "/app/purchasing/receiving",
  },
  {
    title: "Transfers",
    description: "Create and track inventory transfers between locations.",
    href: "/app/warehouse/transfers",
  },
  {
    title: "Consignment Rugs",
    description: "Track consignment inventory, sales, and vendor payments.",
    href: "/app/inventory/consignment",
  },
  {
    title: "Delivery Dispatch",
    description: "Plan routes, assign stops to trucks, and manage deliveries.",
    href: "/app/dispatch",
  },
  {
    title: "Driver's Screen",
    description: "Your delivery run today: each stop, directions, and proof of delivery.",
    href: "/app/dispatch/driver",
  },
  {
    title: "Pickup Schedule",
    description: "Returns to collect from customers, by date, to put on a delivery run.",
    href: "/app/warehouse/pickups",
  },
  {
    title: "Returns Queue",
    description: "Inspect and restock returned items.",
    href: "/app/warehouse/returns",
  },
  {
    title: "Set aside",
    description:
      "Stock in quarantine: damaged, a wrong item, an incomplete set. Put it back on sale or write it off.",
    href: "/app/warehouse/set-aside",
  },
  {
    title: "Locations",
    description: "Manage store locations, zones, and stock positions.",
    href: "/app/warehouse/locations",
  },
];

export default async function WarehouseHubPage() {
  const { holds } = await requirePage(undefined, {
    permission: "warehouse.read",
    feature: "warehousing",
    also: hubCardKeys(ITEMS),
  });
  return <CardGrid title="Warehouse" items={visibleHubCards(ITEMS, holds)} />;
}
