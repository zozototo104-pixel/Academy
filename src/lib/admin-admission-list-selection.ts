// Identity of the exact admissions response, including each explicit new
// search intent. The revision disambiguates A -> B -> A while the earlier
// request is still in flight, even if the final search text matches.
export function admissionResultsKey(input: {
  userId: string | null
  kind: 'STUDY' | 'SERVICE' | null
  search: string
  status: string
  page: number
  pageSize: number
  refresh: number
  revision: number
}): string {
  return JSON.stringify([
    input.userId, input.kind, input.search, input.status, input.page,
    input.pageSize, input.refresh, input.revision,
  ])
}

export function canChooseAdmissionResult(
  loadedKey: string | null,
  requestedKey: string,
  loading: boolean,
  renderedRevision: number,
  currentRevision: number,
): boolean {
  return !loading && loadedKey !== null && loadedKey === requestedKey && renderedRevision === currentRevision
}
