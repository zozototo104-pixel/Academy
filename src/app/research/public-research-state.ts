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
