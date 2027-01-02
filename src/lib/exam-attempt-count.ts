// Shared by the official exam endpoints and read-only student views.
export function countedExamAttempts(userId: string, since: Date) {
  return { userId, status: { in: ['GRADED', 'EXPIRED', 'NEEDS_REVIEW'] }, createdAt: { gte: since } }
}
