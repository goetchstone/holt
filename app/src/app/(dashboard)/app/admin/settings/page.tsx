// /app/src/app/(dashboard)/app/admin/settings/page.tsx
//
// Admin › Settings: the list of every settings area, grouped
// (components/settings/SettingsHome.tsx). Each area is a page of its own with
// its own Save ([area]/page.tsx); Integrations, Configuration and the module
// pages are screens of their own. See docs/domains/modules.md.

import { requirePage } from "@/lib/auth/requirePage";
import { SettingsHome } from "@/components/settings/SettingsHome";

export default async function SettingsPage() {
  await requirePage(undefined, { permission: "admin.settings" });
  return <SettingsHome />;
}
