import { createHash } from 'node:crypto'

export const BANK_REVIEW_CONTENT_FIELDS = [
  'programId', 'knowledgeItemId', 'bookId', 'type', 'text', 'options',
  'correctAnswer', 'modelAnswer', 'sourceEvidence', 'sourceBookTitle',
  'sourceLocator', 'rubric', 'correctRationale', 'distractorRationales',
] as const

type ReviewField = (typeof BANK_REVIEW_CONTENT_FIELDS)[number]
type ReviewContent = Partial<Record<ReviewField, unknown>>

function parseRecord(value: unknown): Record<string, unknown> | null {
  try {
    const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch { return null }
}

function jsonArrayOrValue(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : value
  } catch { return value }
}

// The ordered fields and tag preserve the meaning of stored v1 fingerprints.
export function bankReviewContentFingerprint(content: ReviewContent): string {
  const fields = BANK_REVIEW_CONTENT_FIELDS.map(field => {
    const value = content[field] ?? null
    return field === 'options' || field === 'distractorRationales' ? jsonArrayOrValue(value) : value
  })
  return 'v1:' + createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

export function hasCurrentBankVerifierVerdict(item: ReviewContent & { reviewNotes?: string | null }) {
  const verifier = parseRecord(parseRecord(item.reviewNotes)?.verifier)
  if (!verifier?.provider || !verifier.model || !verifier.verifiedAt || verifier.pending) return false
  // Preserve older untouched results. Future generated rows carry an exact
  // witness, and this route explicitly invalidates older results on edit.
  return !Object.hasOwn(verifier, 'contentFingerprint') || verifier.contentFingerprint === bankReviewContentFingerprint(item)
}

export function bankReviewEditMetadata(
  previous: ReviewContent & { qualityFlags: string | null; reviewNotes: string | null },
  next: ReviewContent & { qualityFlags: string | null },
  humanNote: string | null | undefined,
) {
  const previousMetadata = parseRecord(previous.reviewNotes)
  const notes = { ...(previousMetadata ?? (previous.reviewNotes ? { humanReviewNote: previous.reviewNotes } : {})) }
  const verifier = parseRecord(notes.verifier)
  const parsedFlags = jsonArrayOrValue(next.qualityFlags)
  const flags = Array.isArray(parsedFlags) ? parsedFlags.map(String) : []
  const independentReviewStale = (flags.includes('SOURCE_GROUNDED') || Boolean(verifier?.provider && verifier.verifiedAt))
    && bankReviewContentFingerprint(previous) !== bankReviewContentFingerprint(next)
  if (humanNote !== undefined && humanNote !== previous.reviewNotes) {
    // A note sent by a human never supplies or replaces machine results.
    if (humanNote) notes.humanReviewNote = humanNote
    else delete notes.humanReviewNote
  }
  if (independentReviewStale) {
    notes.verifier = { ...verifier, pending: true, pendingReason: 'تغيّر محتوى السؤال بعد التدقيق المستقل؛ يلزم تدقيق الإصدار المعدّل.' }
    return {
      qualityFlags: JSON.stringify(flags.filter(flag => flag !== 'SOURCE_GROUNDED')),
      reviewNotes: JSON.stringify(notes),
    }
  }
  if (humanNote === undefined || humanNote === previous.reviewNotes) return {}
  // Preserve the legacy plain-text display when there is no machine evidence.
  if (!previousMetadata && !parseRecord(humanNote)) return { reviewNotes: humanNote }
  return { reviewNotes: Object.keys(notes).length ? JSON.stringify(notes) : null }
}
