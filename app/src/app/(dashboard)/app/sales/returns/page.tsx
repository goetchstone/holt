// /app/src/app/(dashboard)/app/sales/returns/page.tsx
//
// Returns list. Gated on the same key as /api/returns, so the page never opens on
// data it can't load.

import { requirePage } from "@/lib/auth/requirePage";
import { ReturnsListView } from "./ReturnsListView";

export default async function ReturnsListPage() {
  await requirePage(undefined, { permission: "sales.return" });
  return <ReturnsListView />;
}
