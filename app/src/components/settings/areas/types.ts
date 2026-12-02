// /app/src/components/settings/areas/types.ts
//
// What every Settings area's form is given (components/settings/SettingsAreaView.tsx).

import type { ComponentType } from "react";
import type { ResolvedAppSettings } from "@/lib/appSettings";
import type { AreaValues } from "@/lib/settings/areaValues";

export interface AreaFormProps {
  /** The area's settings as they are on screen (lib/settings/areaValues.ts). */
  values: AreaValues;
  /** Change one of them. Nothing is saved until the page is. */
  set: (field: string, value: unknown) => void;
  /** All the settings as last loaded or saved, for what an area shows but doesn't edit. */
  settings: ResolvedAppSettings;
  /** Save the page now, with any of the area's own actions (settingsAreas.ts `actions`). */
  save: (actions?: Record<string, unknown>, savedMessage?: string) => Promise<boolean>;
  saving: boolean;
}

export interface AreaFormEntry {
  Form: ComponentType<AreaFormProps>;
  /** What the page says once saved, when there is more to say than "Saved." */
  savedMessage?: string;
}
