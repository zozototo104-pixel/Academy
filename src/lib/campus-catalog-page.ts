export const catalogModes = ['all', 'private', 'members', 'read', 'download'] as const
export type CatalogMode = typeof catalogModes[number]
export const catalogPageSize = 20

type Row = { id: string }
type Item<T extends Row> = T & { mode: string }

// Apply the permission filter before pagination, scanning the publication-
// scoped catalogue in bounded batches. A sparse filter never reports the
// catalogue empty while there is still an unchecked suffix.
export async function catalogPage<T extends Row>(
  after: string,
  mode: CatalogMode,
  next: (after: string, count: number) => Promise<Item<T>[]>,
  budget = 600,
) {
  const items: Item<T>[] = []
  let scanned = 0
  let cursor = after
  while (scanned < budget) {
    const count = Math.min(mode === 'all' ? catalogPageSize + 1 : 100, budget - scanned)
    const rows = await next(cursor, count)
    for (const row of rows) {
      cursor = row.id
      scanned++
      if (mode !== 'all' && row.mode !== mode) continue
      if (items.length === catalogPageSize) {
        return { items, nextAfter: items[items.length - 1].id, scanIncomplete: false }
      }
      items.push(row)
    }
    if (rows.length < count) return { items, nextAfter: null, scanIncomplete: false }
  }
  return { items, nextAfter: cursor, scanIncomplete: true }
}
