// Match only the Prisma predicates used by regeneration's chunk and
// knowledge reads. Unknown operators are fixture errors, not a match.
type SourceRow = Record<string, unknown>
export function matchesRegenerationSource(
  row: SourceRow, where: SourceRow, book: SourceRow,
): boolean {
  return Object.entries(where).every(([field, condition]) => {
    if (field === 'AND' || field === 'OR') {
      if (!Array.isArray(condition)) throw new Error(`Unexpected ${field} fixture operator`)
      const matches = (clause: SourceRow) => matchesRegenerationSource(row, clause, book)
      return field === 'AND' ? condition.every(matches) : condition.some(matches)
    }
    if (field === 'book') {
      return row.bookId === book.id && matchesRegenerationSource(book, condition as SourceRow, book)
    }
    if (!(field in row)) throw new Error(`Missing fixture source field: ${field}`)
    const value = row[field]
    if (condition && typeof condition === 'object') {
      return Object.entries(condition).every(([operator, expected]) => {
        switch (operator) {
          case 'in': return Array.isArray(expected) && expected.includes(value)
          case 'notIn': return Array.isArray(expected) && !expected.includes(value)
          case 'not': return value !== expected
          case 'gte': return typeof value === 'number' && typeof expected === 'number' && value >= expected
          case 'lte': return typeof value === 'number' && typeof expected === 'number' && value <= expected
          default: throw new Error(`Unexpected fixture source operator: ${operator}`)
        }
      })
    }
    return value === condition
  })
}

export const legacyRegenerationBook = {
  id: 'book-1', programId: 'prog-1', progressiveSourceRevision: null, progressiveSourceKind: null,
}

// No attempt to simulate PostgreSQL locking. Check the contract and return
// the fixtures selected by it; the PostgreSQL suite covers the real locks.
export async function lockRegenerationSource(
  sql: TemplateStringsArray, id: unknown, programId?: unknown,
) {
  const query = sql.join('?').replace(/\s+/g, ' ').trim()
  if (query === 'SELECT id FROM "Unit" WHERE id = ? AND "programId" = ? FOR SHARE') {
    if (id !== 'unit-1' || programId !== 'prog-1') throw new Error('Unexpected unit lock scope')
    return [{ id }]
  }
  if (query === 'SELECT id FROM "Book" WHERE id = ? AND "programId" = ? FOR SHARE') {
    if (id !== 'book-1' || programId !== 'prog-1') throw new Error('Unexpected book lock scope')
    return [{ id }]
  }
  if (query === 'SELECT id FROM "Book" WHERE id IN (?) ORDER BY id FOR SHARE') {
    if (JSON.stringify(id && typeof id === 'object' && 'values' in id ? id.values : null) !== '["book-1"]') {
      throw new Error('Unexpected book knowledge lock scope')
    }
    return [{ id: 'book-1' }]
  }
  throw new Error(`Unexpected fixture lock: ${query}`)
}
