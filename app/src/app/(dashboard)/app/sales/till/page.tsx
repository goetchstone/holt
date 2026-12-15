// /app/src/app/(dashboard)/app/sales/till/page.tsx
//
// Till open/close register flow (per-store register list, denomination counts,
// open-till summaries, close-out, recent history) -- App Router port of the
// legacy pages/sales/till.tsx. Opens on "View orders" (sales.read); clearing a
// register's variance block is offered to holders of "Adjust till counts"
// (pos.till.adjust), the key registers/[id]/unblock.ts requires. Reads + writes
// the shared /api/registers, /api/tills REST endpoints. The one-till detail
// route lives at /sales/till/[id].

import { requirePage } from "@/lib/auth/requirePage";
import { TillView } from "./TillView";

export default async function TillPage() {
  const { holds } = await requirePage(undefined, {
    permission: "sales.read",
    feature: "tills",
    also: ["pos.till.adjust"],
  });
  return <TillView canClearBlock={holds["pos.till.adjust"]} />;
}
