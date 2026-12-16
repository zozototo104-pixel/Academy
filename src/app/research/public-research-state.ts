// State transitions for the public /research page, kept pure so the
// intake gate can be tested by behaviour instead of by source text.
//
// The server is the only authority on whether researcher intake is open:
// only an explicit `intakeOpen: true` in a current response opens the
// apply button. A missing field, a false value, or any other shape keeps
// it closed, and the server still rejects submissions while closed.

export interface PublicResearchStateLike<P, S extends { id: string }, R extends { id: string }, J extends { id: string }> {
  intakeOpen?: boolean
  pagination?: P
  submissions: S[]
  researchers: R[]
  journalIssues: J[]
}

export function applyPublicResearchResponse<P, S extends { id: string }, R extends { id: string }, J extends { id: string }>(
  prev: PublicResearchStateLike<P, S, R, J>,
  json: any,
  append?: boolean,
): PublicResearchStateLike<P, S, R, J> {
  const intakeOpen = json?.intakeOpen === true
  if (append) {
    return {
      intakeOpen,
      pagination: json.pagination,
      submissions: [
        ...prev.submissions,
        ...(json.submissions || []).filter((s: any) => !prev.submissions.some((x) => x.id === s.id)),
      ],
      researchers: [
        ...prev.researchers,
        ...(json.researchers || []).filter((r: any) => !prev.researchers.some((x) => x.id === r.id)),
      ],
      journalIssues: prev.journalIssues.length > (json.journalIssues?.length ?? 0) ? prev.journalIssues : (json.journalIssues || prev.journalIssues),
    }
  }
  return {
    intakeOpen,
    pagination: json.pagination,
    submissions: json.submissions || [],
    researchers: json.researchers || [],
    journalIssues: json.journalIssues || [],
  }
}

export function appendPublicJournalIssues<P, S extends { id: string }, R extends { id: string }, J extends { id: string }>(
  prev: PublicResearchStateLike<P, S, R, J>,
  json: any,
): PublicResearchStateLike<P, S, R, J> {
  // The issues-only response carries no intake state; keep the last
  // server-proven value instead of inventing one.
  return {
    ...prev,
    journalIssues: [
      ...prev.journalIssues,
      ...(json.journalIssues || []).filter((j: any) => !prev.journalIssues.some((x) => x.id === j.id)),
    ],
  }
}

// A page response carries the authoritative intake state; issue pagination
// does not. Page requests may supersede prior requests, but pagination can
// only start when idle. Stale callbacks cannot release a newer request.
type PublicResearchRequestKind = 'page' | 'issues'

export interface LatestRequestTracker {
  begin: (kind: PublicResearchRequestKind) => number | null
  isLatest: (requestId: number) => boolean
  finish: (requestId: number) => void
}

export function createLatestRequestTracker(): LatestRequestTracker {
  let latestRequestId = 0
  let activeRequestId: number | null = null
  return {
    begin: (kind) => {
      if (kind === 'issues' && activeRequestId !== null) return null
      activeRequestId = ++latestRequestId
      return activeRequestId
    },
    isLatest: (requestId) => requestId === activeRequestId,
    finish: (requestId) => {
      if (requestId === activeRequestId) activeRequestId = null
    },
  }
}

export async function runLatestRequest<T>(
  tracker: LatestRequestTracker,
  operation: () => Promise<T>,
  handlers: {
    success: (result: T) => void
    error: (err: unknown) => void
    finally?: () => void
  },
  kind: PublicResearchRequestKind = 'page',
): Promise<void> {
  const requestId = tracker.begin(kind)
  if (requestId === null) return
  try {
    const result = await operation()
    if (tracker.isLatest(requestId)) handlers.success(result)
  } catch (err) {
    if (tracker.isLatest(requestId)) handlers.error(err)
  } finally {
    if (tracker.isLatest(requestId)) {
      tracker.finish(requestId)
      handlers.finally?.()
    }
  }
}
