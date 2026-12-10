// /app/src/lib/savedRecord.ts
//
// Add or edit. A list's "Add New" opens its form with an empty record ({}), so
// a form that asks "was I given a record?" takes every new one for an edit and
// saves it to /api/<things>/undefined, which fails with "Invalid ... ID".
// A record is being edited when it has an id.

export function isSavedRecord<T extends { id?: number | null }>(
  record: T | null | undefined,
): record is T & { id: number } {
  return record?.id != null;
}
