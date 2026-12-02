"use client";

// /app/src/components/settings/SettingsAreaView.tsx
//
// One area of Admin › Settings (lib/settings/settingsAreas.ts): its title, its
// fields, and a Save that sends that area's settings and nothing else
// (lib/settings/areaValues.ts saveBody). The save bar shows once something on
// the page differs from what was loaded, with Discard beside it. A save made
// over someone else's newer one is refused by the server, which says so.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "react-toastify";
import { Info, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getErrorMessage } from "@/lib/toastError";
import type { ResolvedAppSettings } from "@/lib/appSettings";
import { isFeatureEnabled } from "@/lib/featureCatalog";
import { getModule } from "@/lib/modules";
import { settingsArea, settingsHref } from "@/lib/settings/settingsAreas";
import { areaValues, changedFields, saveBody, type AreaValues } from "@/lib/settings/areaValues";
import { useUnsavedSettings } from "./SettingsShell";
import { SettingsAreaHeader } from "./SettingsPageHeader";
import { AREA_FORMS } from "./areas";

/** The server's own words from a failed request's body, when it sent any (rule 11). */
function serverError(data: unknown, fallback: string): string {
  if (data && typeof data === "object") {
    const msg = (data as { error?: unknown }).error;
    if (typeof msg === "string" && msg.trim()) return msg;
  }
  return fallback;
}

interface Loaded {
  settings: ResolvedAppSettings;
  version: string | null;
  values: AreaValues;
}

/** The page's settings: as loaded, as edited, and saving them. */
function useSettingsArea(slug: string) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [values, setValues] = useState<AreaValues | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Bumped whenever what is on screen is replaced (loaded, saved, discarded), so a
  // form holding typed text of its own starts again from the values.
  const [generation, setGeneration] = useState(0);
  const { setUnsaved } = useUnsavedSettings();

  const take = useCallback(
    (data: { settings: ResolvedAppSettings; settingsVersion?: string | null }) => {
      const next = areaValues(slug, data.settings);
      setLoaded({ settings: data.settings, version: data.settingsVersion ?? null, values: next });
      setValues(next);
      setGeneration((g) => g + 1);
    },
    [slug],
  );

  useEffect(() => {
    let live = true;
    fetch("/api/admin/settings")
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(serverError(data, "Couldn't load the settings."));
        if (live) take(data);
      })
      .catch((err: unknown) => {
        if (live) setLoadError(getErrorMessage(err, "Couldn't load the settings."));
      });
    return () => {
      live = false;
    };
  }, [take]);

  const changed = useMemo(
    () => (loaded && values ? changedFields(loaded.values, values) : []),
    [loaded, values],
  );
  const unsaved = changed.length > 0;

  useEffect(() => {
    setUnsaved(unsaved);
  }, [unsaved, setUnsaved]);
  useEffect(() => () => setUnsaved(false), [setUnsaved]);

  const set = useCallback((field: string, value: unknown) => {
    setValues((prev) => (prev ? { ...prev, [field]: value } : prev));
  }, []);

  const discard = useCallback(() => {
    if (!loaded) return;
    setValues(loaded.values);
    setGeneration((g) => g + 1);
  }, [loaded]);

  /** Save the page, with any of the area's own actions beside it. */
  const save = useCallback(
    async (actions: Record<string, unknown> = {}, savedMessage = "Saved.") => {
      if (!values || !loaded) return false;
      const area = settingsArea(slug);
      const allowed = new Set(area?.actions ?? []);
      const extra = Object.fromEntries(Object.entries(actions).filter(([k]) => allowed.has(k)));
      setSaving(true);
      try {
        const res = await fetch("/api/admin/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...saveBody(slug, values, loaded.version), ...extra }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(serverError(data, "Couldn't save these settings."));
        take(data);
        toast.success(savedMessage);
        return true;
      } catch (err: unknown) {
        toast.error(getErrorMessage(err, "Couldn't save these settings."));
        return false;
      } finally {
        setSaving(false);
      }
    },
    [slug, values, loaded, take],
  );

  return { loaded, values, loadError, saving, unsaved, generation, set, discard, save };
}

/** The module an area belongs to is switched off: say so, and where to turn it on. */
function ModuleOffNotice({ moduleKey }: Readonly<{ moduleKey: string }>) {
  const name = getModule(moduleKey)?.name ?? moduleKey;
  return (
    <div className="mb-6 flex items-start gap-3 rounded-lg border border-brand-gold/40 bg-brand-gold/10 px-4 py-3 text-sm text-brand-black">
      <Info className="mt-0.5 h-4 w-4 flex-none text-brand-gold" aria-hidden="true" />
      <p>
        {name} is switched off, so these settings do nothing until it is turned on in{" "}
        <Link href={settingsHref("modules")} className="font-medium underline">
          Modules
        </Link>
        .
      </p>
    </div>
  );
}

function SaveBar({
  saving,
  onSave,
  onDiscard,
}: Readonly<{ saving: boolean; onSave: () => void; onDiscard: () => void }>) {
  return (
    <div className="sticky bottom-4 z-20 mt-8">
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-white/95 px-4 py-3 shadow-lg backdrop-blur"
      >
        <p className="text-sm font-medium text-brand-black">You have unsaved changes</p>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={onDiscard} disabled={saving}>
            Discard
          </Button>
          <Button size="sm" onClick={onSave} disabled={saving}>
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function SettingsAreaView({ slug }: Readonly<{ slug: string }>) {
  const area = settingsArea(slug);
  const form = useSettingsArea(slug);
  const entry = AREA_FORMS[slug];
  if (!area || !entry) return null;
  const Form = entry.Form;
  const features = form.loaded?.settings.features ?? {};
  const moduleOff = area.module ? !isFeatureEnabled(features, area.module) : false;

  let body;
  if (form.loadError) {
    body = (
      <div className="rounded-xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-800">
        {form.loadError}
      </div>
    );
  } else if (!form.loaded || !form.values) {
    body = (
      <div className="flex items-center gap-2 py-10 text-sm text-brand-gray">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading…
      </div>
    );
  } else {
    body = (
      <Form
        key={form.generation}
        values={form.values}
        set={form.set}
        settings={form.loaded.settings}
        save={form.save}
        saving={form.saving}
      />
    );
  }

  return (
    <div className="max-w-3xl pb-10">
      <SettingsAreaHeader slug={slug} />
      {form.loaded && moduleOff && area.module ? <ModuleOffNotice moduleKey={area.module} /> : null}
      <div className="space-y-6">{body}</div>
      {form.unsaved ? (
        <SaveBar
          saving={form.saving}
          onSave={() => void form.save({}, entry.savedMessage)}
          onDiscard={form.discard}
        />
      ) : null}
    </div>
  );
}
