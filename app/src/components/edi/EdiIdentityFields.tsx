"use client";

// /app/src/components/edi/EdiIdentityFields.tsx
//
// An EDI identity as two fields: the kind of id, and the id. The store's own
// (Admin › Settings) and each vendor's (the vendor's edit form) are entered the
// same way, from one list of kinds (lib/edi/ediShared.ts). Both or neither: the
// server refuses half of one.

import { EDI_ID_MAX, EDI_QUALIFIERS, type EdiParty } from "@/lib/edi/ediShared";

const fieldClass = "w-full rounded border border-brand-gray/40 px-3 py-2 text-sm";

export function EdiIdentityFields({
  idPrefix,
  value,
  onChange,
  disabled = false,
}: Readonly<{
  /** Makes the two fields' ids unique on the page. */
  idPrefix: string;
  /** Null when neither field holds anything. */
  value: EdiParty | null;
  onChange: (identity: EdiParty | null) => void;
  disabled?: boolean;
}>) {
  const qualifier = value?.qualifier ?? "";
  const id = value?.id ?? "";
  const set = (next: EdiParty) => onChange(next.qualifier || next.id ? next : null);
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div>
        <label htmlFor={`${idPrefix}-qualifier`} className="mb-1 block text-sm text-brand-gray">
          Kind of EDI id
        </label>
        <select
          id={`${idPrefix}-qualifier`}
          value={qualifier}
          onChange={(e) => set({ qualifier: e.target.value, id })}
          className={fieldClass}
          disabled={disabled}
        >
          <option value="">Not set</option>
          {EDI_QUALIFIERS.map((q) => (
            <option key={q.code} value={q.code}>
              {q.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`${idPrefix}-id`} className="mb-1 block text-sm text-brand-gray">
          EDI id
        </label>
        <input
          id={`${idPrefix}-id`}
          type="text"
          value={id}
          maxLength={EDI_ID_MAX}
          onChange={(e) => set({ qualifier, id: e.target.value })}
          className={fieldClass}
          autoComplete="off"
          disabled={disabled}
        />
      </div>
    </div>
  );
}
