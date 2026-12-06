// Read path only. Catalog imports may retain the editor's legacy text format;
// keep the student's display contract string[] without changing stored records.
export function studentUnitObjectives(value: string | null | undefined): string[] {
  const raw = value?.trim()
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    }
    return typeof parsed === 'string' && parsed.trim() ? [parsed] : []
  } catch {
    // Never display fragments of a broken serialized list/object as objectives.
    // Keep a bracketed human label such as "[تمهيد] وصف المفهوم" as ordinary text.
    if ((raw.startsWith('[') || raw.startsWith('{')) && !/^\[[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]*\]\s+\S/u.test(raw)) return []
    return raw.split(/[\n،,]/).map(item => item.trim()).filter(Boolean)
  }
}
