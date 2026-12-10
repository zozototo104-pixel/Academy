import { createHash } from 'node:crypto'

const V1_FIELDS = [
  'programId', 'knowledgeItemId', 'bookId', 'type', 'text', 'options',
  'correctAnswer', 'modelAnswer', 'sourceEvidence', 'sourceBookTitle',
  'sourceLocator', 'rubric', 'correctRationale', 'distractorRationales',
] as const

const BANK_REVIEW_CONTENT_FIELDS = [...V1_FIELDS, 'cognitiveSkill', 'difficulty'] as const

type ReviewField = (typeof BANK_REVIEW_CONTENT_FIELDS)[number]
type ReviewContent = Partial<Record<ReviewField, unknown>>

type ReviewSnapshot = ReviewContent & {
  id: string
  updatedAt: Date
  status: string
  reviewNotes: string | null
  qualityFlags: string | null
}

export function bankReviewRevisionWhere(item: ReviewSnapshot) {
  return {
    id: item.id, updatedAt: item.updatedAt, status: item.status,
    reviewNotes: item.reviewNotes, qualityFlags: item.qualityFlags,
    ...Object.fromEntries(BANK_REVIEW_CONTENT_FIELDS.filter(key => key in item).map(key => [key, item[key]])),
  }
}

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

export function bankReviewContentFingerprint(content: ReviewContent, version: 'v1' | 'v2' = 'v2'): string {
  const keys = version === 'v1' ? V1_FIELDS : BANK_REVIEW_CONTENT_FIELDS
  const fields = keys.map(field => {
    const value = content[field] ?? null
    return field === 'options' || field === 'distractorRationales' ? jsonArrayOrValue(value) : value
  })
  return version + ':' + createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

export function bankVerifierCoverage(item: ReviewContent & { reviewNotes?: string | null }) {
  const verifier = parseRecord(parseRecord(item.reviewNotes)?.verifier)
  if (!verifier?.provider || !verifier.model || !verifier.verifiedAt || verifier.pending || verifier.source === 'reverify') return null
  // Untouched historical verdicts cover content and never attest the classification.
  if (!Object.hasOwn(verifier, 'contentFingerprint')) return 'content-only'
  const fingerprint = verifier.contentFingerprint
  if (typeof fingerprint !== 'string') return null
  const version = fingerprint.startsWith('v1:') ? 'v1' : 'v2'
  if (fingerprint !== bankReviewContentFingerprint(item, version)) return null
  return version === 'v1' ? 'content-only' : 'content-and-classification'
}

export function hasCurrentBankVerifierVerdict(item: ReviewContent & { reviewNotes?: string | null }) {
  return bankVerifierCoverage(item) !== null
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
  const independentReviewStale = (flags.includes('SOURCE_GROUNDED') || Boolean(verifier?.provider && verifier.verifiedAt) || verifier?.source === 'reverify')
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
