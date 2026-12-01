// /app/src/app/(dashboard)/app/admin/settings/[area]/page.tsx
//
// One area of Admin › Settings (lib/settings/settingsAreas.ts), with its own
// Save (components/settings/SettingsAreaView.tsx). Integrations, Configuration
// and Modules have routes of their own beside this one.
//
// A module's own settings page lived at /app/admin/settings/<module> until the
// areas had pages; that address is sent on to /app/admin/settings/modules/<module>.

import { notFound, redirect } from "next/navigation";
import { requirePage } from "@/lib/auth/requirePage";
import { getAppSettings } from "@/lib/appSettings";
import { isModuleSettingsRoutable } from "@/lib/modules";
import { settingsArea } from "@/lib/settings/settingsAreas";
import { editsHere } from "@/lib/settings/areaValues";
import { SettingsAreaView } from "@/components/settings/SettingsAreaView";

export default async function SettingsAreaPage({
  params,
}: Readonly<{ params: Promise<{ area: string }> }>) {
  await requirePage(undefined, { permission: "admin.settings" });
  const { area: slug } = await params;

  if (settingsArea(slug) && editsHere(slug)) return <SettingsAreaView slug={slug} />;

  const settings = await getAppSettings();
  if (isModuleSettingsRoutable(settings.features, slug)) {
    redirect(`/app/admin/settings/modules/${slug}`);
  }
  notFound();
}
