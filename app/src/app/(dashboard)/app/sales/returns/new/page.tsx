// /app/src/app/(dashboard)/app/sales/returns/new/page.tsx
//
// Start a return. Gated on the key that submits it (/api/returns). The view reads
// ?orderId=, so it renders inside a Suspense boundary.

import { Suspense } from "react";
import { requirePage } from "@/lib/auth/requirePage";
import { NewReturnView } from "./NewReturnView";

export default async function NewReturnPage() {
  await requirePage(undefined, { permission: "sales.return" });
  return (
    <Suspense fallback={null}>
      <NewReturnView />
    </Suspense>
  );
}
