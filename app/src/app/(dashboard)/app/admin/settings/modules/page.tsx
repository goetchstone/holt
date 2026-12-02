// /app/src/app/(dashboard)/app/admin/settings/modules/page.tsx
//
// Admin › Settings › Modules: which parts of Holt are on, and links to the
// pages of those that have their own (modules/[module]). Its own route because
// the module pages live under it; the form is the shared settings area's.

import { requirePage } from "@/lib/auth/requirePage";
import { SettingsAreaView } from "@/components/settings/SettingsAreaView";

export default async function SettingsModulesPage() {
  await requirePage(undefined, { permission: "admin.settings" });
  return <SettingsAreaView slug="modules" />;
}
