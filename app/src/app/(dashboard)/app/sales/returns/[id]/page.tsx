// /app/src/app/(dashboard)/app/sales/returns/[id]/page.tsx
//
// One return. Gated on the same key as /api/returns/[id].

import { requirePage } from "@/lib/auth/requirePage";
import { ReturnDetailView } from "./ReturnDetailView";

export default async function ReturnDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePage(undefined, { permission: "sales.return" });
  return <ReturnDetailView id={id} />;
}
