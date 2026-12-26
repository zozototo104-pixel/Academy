import { researchEnrollmentLinkConflict } from './thesis-enrollment-link'
import type { Prisma, ThesisDraft } from '@prisma/client'
import { db } from '@/lib/db'
import { canReviewResearch, reviewerSelect, reviewAdmissionSelect } from '@/lib/thesis-review-access'
import { thesisGate } from '@/lib/progression'
import { getServiceFlow } from '@/lib/service-flows'
import { getStorageDownloadPathForKey } from '@/lib/storage'

export type DraftActor = { id: string; role: string; name?: string | null }
type Client = Prisma.TransactionClient
export const draftChunkSize = 4 * 1024 * 1024
export const maxDraftSize = 20 * 1024 * 1024
export const draftStatuses = ['PLAN_APPROVED', 'FINAL_NEEDS_REVISION']

export class DraftError extends Error {
  constructor(message: string, public status: number) { super(message) }
}

export function draftView(draft: ThesisDraft) {
  const { storageKey, uploadId, ...row } = draft
  return { ...row, downloadUrl: getStorageDownloadPathForKey(storageKey) }
}

// All mutations follow the same admission -> research lock order as the
// title/plan workflow; the final file and analysis are never updated here.
export async function draftScope(tx: Client, actor: DraftActor, thesisId: string, lock = false) {
  const anchor = await tx.thesisSubmission.findUnique({ where: { id: thesisId }, select: { admissionId: true, userId: true } })
  if (!anchor || !anchor.admissionId) throw new DraftError('البحث غير متاح ضمن تسجيل محدد', 404)
  if (actor.role === 'STUDENT' && actor.id !== anchor.userId) throw new DraftError('البحث غير متاح ضمن صلاحياتك', 404)
  if (lock) {
    const admissions = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "AdmissionApplication" WHERE id = ${anchor.admissionId} FOR UPDATE`
    const theses = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "ThesisSubmission" WHERE id = ${thesisId} FOR UPDATE`
    if (admissions.length !== 1 || theses.length !== 1) throw new DraftError('تغيّر نطاق البحث', 409)
  }
  const thesis = await tx.thesisSubmission.findUnique({
    where: { id: thesisId },
    select: { id: true, admissionId: true, userId: true, title: true, status: true, planVersion: true, titleRevision: true, ...reviewerSelect,
      admission: { select: { id: true, ...reviewAdmissionSelect, programId: true, status: true,
        programRef: { select: { slug: true, category: true, semestersCount: true } } } },
    },
  })
  const admission = thesis?.admission
  if (!thesis || !admission?.programId || !admission.programRef || thesis.admissionId !== anchor.admissionId ||
      thesis.userId !== anchor.userId || admission.userId !== thesis.userId ||
      !(actor.role === 'ADMIN' || (actor.role === 'STUDENT' && actor.id === thesis.userId) ||
        canReviewResearch(thesis, actor))) {
    throw new DraftError('البحث غير متاح ضمن صلاحياتك', 404)
  }
  return { thesis, admission, programId: admission.programId, program: admission.programRef }
}

export async function draftStageOpen(tx: Client, scope: Awaited<ReturnType<typeof draftScope>>, lockEnrollment = false) {
  const { thesis, admission, programId, program } = scope
  if (!draftStatuses.includes(thesis.status) || !['SUPERVISOR_ASSIGNED', 'THESIS'].includes(admission.status) ||
      program.category === 'SERVICE' || getServiceFlow(program.slug)?.isStudyProgram === false) return false
  // Read-only draft lists remain lock-free; mutations must re-read the live
  // enrollment after the official identity lock and hold it until commit.
  if (lockEnrollment) await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE "userId" = ${thesis.userId} AND "programId" = ${programId} FOR UPDATE`
  const [count, enrollment] = await Promise.all([
    tx.admissionApplication.count({ where: { userId: thesis.userId, programId, status: { not: 'REJECTED' } } }),
    tx.enrollment.findUnique({ where: { userId_programId: { userId: thesis.userId, programId } }, select: { id: true, status: true, certificateNo: true, admissionId: true } }),
  ])
  if (count !== 1 || enrollment?.status !== 'ACTIVE' || researchEnrollmentLinkConflict(enrollment, admission.id) || enrollment.certificateNo) return false
  return (await thesisGate(tx, { id: enrollment.id, userId: thesis.userId, programId }, program, { forSubmission: true })).open
}

export function sameDraftGeneration(row: { planVersion: number; titleRevision: number }, current: { planVersion: number; titleRevision: number }) {
  return row.planVersion === current.planVersion && row.titleRevision === current.titleRevision
}

export function draftTransaction<T>(fn: (tx: Client) => Promise<T>) {
  return db.$transaction(fn, { timeout: 25_000 })
}
