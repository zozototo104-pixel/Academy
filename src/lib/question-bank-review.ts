function safeJson(value: unknown, fallback: any = null) {
  try {
    if (typeof value === 'string') return JSON.parse(value)
    return value ?? fallback
  } catch (error) {
    console.warn('Failed to parse question bank JSON value; using fallback.', error)
    return fallback
  }
}

const APPROVAL_CLEARED_FLAGS = new Set(['NEEDS_HUMAN_REVIEW', 'LEGACY_GROUNDING_UNVERIFIED'])

export function cleanApprovedQualityFlags(value: unknown) {
  const flags = safeJson(value, [])
  const clean = Array.isArray(flags) ? flags.map(String).filter((flag) => !APPROVAL_CLEARED_FLAGS.has(flag)) : []
  return JSON.stringify(Array.from(new Set(clean)))
}

export function orderQuestionBankItemsForReview(items: Array<{ id: string; status: string; createdAt: Date | string }>) {
  return [...items].sort((a, b) => {
    if (a.status === 'PENDING_REVIEW' && b.status !== 'PENDING_REVIEW') return -1
    if (a.status !== 'PENDING_REVIEW' && b.status === 'PENDING_REVIEW') return 1
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  })
}

type QuestionBankReviewItem = {
  verifierProvider?: string | null
  verifierModel?: string | null
  verificationPending?: boolean
  qualityFlags?: readonly string[] | null
}

// A returned array includes pending and rejected items, not only accepted
// questions. Keep the count of actual source-grounded results separate.
export function describeQuestionBankReview(
  items: readonly QuestionBankReviewItem[],
  context: { generatorProvider: string; generatorModel: string; inputCount: number },
) {
  const pendingCount = items.filter(item => item.verificationPending).length
  const groundedCount = items.filter(item => !item.verificationPending && item.qualityFlags?.includes('SOURCE_GROUNDED')).length
  const reviewState = !items.length ? 'NO_REVIEWABLE_QUESTIONS'
    : pendingCount && !groundedCount ? 'REVIEW_PENDING'
      : pendingCount ? 'PARTIALLY_VERIFIED'
        : groundedCount ? 'REVIEW_RETURNED' : 'NO_QUESTION_GROUNDED'
  const verifier = items.find(item => !item.verificationPending && item.verifierProvider && item.verifierModel)
  return {
    provider: verifier?.verifierProvider ?? null,
    model: verifier?.verifierModel ?? null,
    outputCount: groundedCount,
    ...(reviewState === 'REVIEW_PENDING' ? { success: false as const, failureCategory: 'VERIFIER_PENDING' } : {}),
    detail: {
      ...context, reviewState,
      returnedCount: items.length, groundedCount, pendingCount,
      notGroundedCount: items.length - pendingCount - groundedCount,
    },
  }
}
