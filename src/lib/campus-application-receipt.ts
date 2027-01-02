const RECEIPT_TYPE = 'campus:application-finalized'
const APPLICATION_ID = /^[a-zA-Z0-9_-]{1,128}$/

export type CampusSubmissionResult = { reference?: string; newStudySubmission?: boolean }
type CampusReceiptWindow = Pick<Window, 'name' | 'parent' | 'location'>

/** One event, only after the official finalize route confirms a new study
 * submission. No reference, file metadata or student details leave the frame. */
export function sendCampusStudySubmissionReceipt(
  frame: CampusReceiptWindow,
  result: CampusSubmissionResult,
  applicationId: string,
  expectedReference: string,
) {
  if (result?.newStudySubmission !== true || !expectedReference || result.reference !== expectedReference ||
      !APPLICATION_ID.test(applicationId) || frame.parent === frame || frame.name !== 'academy-campus-service') return false
  try {
    frame.parent.postMessage({ type: RECEIPT_TYPE, applicationId }, frame.location.origin)
    return true
  } catch {
    // The actual official admission is already committed; a UI notification
    // failure must not turn it into a failed submission or prompt a duplicate.
    return false
  }
}

export function isCampusServiceFrameMessage(
  event: Pick<MessageEvent, 'origin' | 'source'>,
  expectedOrigin: string,
  expectedSource: Window | null | undefined,
) {
  return Boolean(expectedSource && event.origin === expectedOrigin && event.source === expectedSource)
}

/** Call only after verifying origin, source window and service route. The
 * opaque application ID stays in memory and is never included in metrics. */
export function claimCampusStudySubmissionReceipt(data: unknown, received: Set<string>) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false
  const { type, applicationId } = data as Record<string, unknown>
  if (type !== RECEIPT_TYPE || typeof applicationId !== 'string' || !APPLICATION_ID.test(applicationId) || received.has(applicationId)) return false
  received.add(applicationId)
  return true
}
