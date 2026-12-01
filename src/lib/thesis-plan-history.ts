import type { Prisma } from '@prisma/client'

type PlanText = {
  id: string
  title: string
  abstract: string
  fileNote?: string | null
  planVersion?: number
}

// Caller serializes updates to the parent research. Retain the actual old
// text before its first mutation, without inventing historical approval.
export async function captureLegacyPlan(tx: Prisma.TransactionClient, thesis: PlanText) {
  if ((thesis.planVersion ?? 0) !== 0) return
  await tx.thesisPlanRevision.upsert({
    where: { thesisId_version: { thesisId: thesis.id, version: 0 } },
    create: { thesisId: thesis.id, version: 0, title: thesis.title, abstract: thesis.abstract,
      fileNote: thesis.fileNote ?? null, origin: 'LEGACY_SNAPSHOT' },
    update: {},
  })
}

export async function recordSubmittedPlan(tx: Prisma.TransactionClient, thesis: PlanText & { planVersion: number }, authorId: string, titleRequestId?: string | null) {
  if (!Number.isSafeInteger(thesis.planVersion) || thesis.planVersion < 1) throw new Error('INVALID_PLAN_VERSION')
  await tx.thesisPlanRevision.create({
    data: { thesisId: thesis.id, version: thesis.planVersion, title: thesis.title, abstract: thesis.abstract,
      fileNote: thesis.fileNote ?? null, origin: 'SUBMITTED', authorId, titleRequestId: titleRequestId || null },
  })
}

export function matchesPlanVersion(current: number, expected: unknown) {
  return expected === undefined ? current === 0 : Number.isSafeInteger(expected) && expected === current
}
