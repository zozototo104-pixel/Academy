import type { Prisma } from '@prisma/client'
import { MEMBER_RUBRIC_VERSION } from '@/lib/defense-member-rubric'

export type SessionResearch = {
  id: string; admissionId: string | null; fileVersion: number; planVersion: number; title: string
  status: string; defenseDate: Date | null; defenseMode: string; defenseMeetingUrl: string | null
  defenseLocation: string | null; extractionCoverage: Prisma.JsonValue
}
export function defenseReportGeneration(thesis: SessionResearch) {
  const coverage = thesis.extractionCoverage
  return coverage && typeof coverage === 'object' && !Array.isArray(coverage) &&
    coverage.fileVersion === thesis.fileVersion && typeof coverage.reportGeneration === 'string'
    ? coverage.reportGeneration : null
}
export async function createScheduledDefenseSession(tx: Prisma.TransactionClient, thesis: SessionResearch, createdById: string, fee?: { feeTransactionId?: string | null; agentMemberSnapshot?: string | null; zoomPasscode?: string | null }) {
  if (!thesis.defenseDate || thesis.status !== 'SCHEDULED') throw new Error('DEFENSE_SESSION_REQUIRES_SCHEDULE')
  // Caller holds the thesis lock (the scheduling update is in this transaction).
  const previous = await tx.defenseSession.findFirst({ where: { thesisId: thesis.id }, orderBy: { attempt: 'desc' }, select: { attempt: true } })
  return tx.defenseSession.create({ data: {
    thesisId: thesis.id, admissionId: thesis.admissionId, fileVersion: thesis.fileVersion, planVersion: thesis.planVersion,
    attempt: (previous?.attempt ?? 0) + 1, title: thesis.title, scheduledAt: thesis.defenseDate, mode: thesis.defenseMode,
    meetingUrl: thesis.defenseMeetingUrl, zoomPasscode: thesis.defenseMode === 'ZOOM' ? fee?.zoomPasscode ?? null : null,
    location: thesis.defenseLocation, reportGeneration: defenseReportGeneration(thesis), createdById,
    feeTransactionId: fee?.feeTransactionId ?? null, agentMemberSnapshot: fee?.agentMemberSnapshot ?? null,
    evaluationPolicy: MEMBER_RUBRIC_VERSION,
  } })
}
export function currentDefenseSession(session: {
  thesisId: string; admissionId: string | null; fileVersion: number; planVersion: number; state: string; scheduledAt: Date; reportGeneration: string | null
}, thesis: SessionResearch) {
  return Boolean(['SCHEDULED','IN_PROGRESS'].includes(session.state) && thesis.status === 'SCHEDULED' && session.admissionId &&
    session.thesisId === thesis.id && session.admissionId === thesis.admissionId &&
    session.fileVersion === thesis.fileVersion && session.planVersion === thesis.planVersion &&
    session.scheduledAt.getTime() === thesis.defenseDate?.getTime() &&
    session.reportGeneration === defenseReportGeneration(thesis))
}

export function defenseStartWindow(scheduledAt: Date, now = new Date()) {
  const elapsed = now.getTime() - scheduledAt.getTime()
  return elapsed >= -15 * 60_000 && elapsed <= 3 * 60 * 60_000
}
