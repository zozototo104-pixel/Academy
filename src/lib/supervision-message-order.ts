export function mergeSupervisionMessages<T extends { id: string; createdAt: string }>(earlier: T[], later: T[]): T[] {
  return [...new Map([...earlier, ...later].map((row) => [row.id, row])).values()]
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export function reconcileLatestSupervisionPage<T extends { id: string; createdAt: string }>(
  previous: { messages: T[]; olderMessagesBefore?: string | null },
  fresh: { messages: T[]; olderMessagesBefore?: string | null },
) {
  const loaded = new Set(previous.messages.map((row) => row.id))
  // A burst can advance by more than one page between polls. In that case
  // don't stitch disconnected windows together and suppress the gap cursor.
  if (!fresh.messages.some((row) => loaded.has(row.id))) return fresh
  return { messages: mergeSupervisionMessages(previous.messages, fresh.messages), olderMessagesBefore: previous.olderMessagesBefore }
}
