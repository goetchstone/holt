// /app/src/app/(dashboard)/app/admin/settings/layout.tsx
//
// Every Admin › Settings page sits in the settings frame: the menu of areas down
// the left (lib/settings/settingsAreas.ts), the page beside it. Each page still
// checks its own permission (requirePage); the frame shows no settings itself.

import { SettingsShell } from "@/components/settings/SettingsShell";

export default function SettingsLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <SettingsShell>{children}</SettingsShell>;
}
