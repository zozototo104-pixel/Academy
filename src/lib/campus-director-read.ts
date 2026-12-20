import type { Prisma } from '@prisma/client'
import {db} from './db'
import {directorCases} from './campus-director-eligibility'
import {studentAdmissionOwnershipWhere} from './student-record-ownership'

export type DirectorApplicant = Parameters<typeof studentAdmissionOwnershipWhere>[0]

export async function readDirectorCases(actor:DirectorApplicant,dbRead:Pick<Prisma.TransactionClient,'admissionApplication'|'enrollment'|'tuitionInstallmentAppeal'|'reopenAppeal'>=db) {
  const [admissions, enrollments] = await Promise.all([
    dbRead.admissionApplication.findMany({
      where: studentAdmissionOwnershipWhere(actor),
      select: { id: true, programId: true },
    }),
    dbRead.enrollment.findMany({ where: { userId: actor.id }, select: { id: true, programId: true } }),
  ])
  const orderBy = [{ createdAt: 'desc' as const }, { id: 'desc' as const }]
  const [installments, appeals] = await Promise.all([
    admissions.length ? dbRead.tuitionInstallmentAppeal.findMany({
      where: { userId: actor.id, admissionId: { in: admissions.map(row => row.id) } },
      orderBy,
      distinct: ['admissionId'],
      select: { id: true, status: true, decidedAt: true, admissionId: true, programId: true },
    }) : [],
    enrollments.length ? dbRead.reopenAppeal.findMany({
      where: { userId: actor.id, enrollmentId: { in: enrollments.map(row => row.id) } },
      orderBy,
      distinct: ['enrollmentId', 'semester', 'unitId'],
      select: { id: true, status: true, decidedAt: true, enrollmentId: true, programId: true, semester: true, unitId: true },
    }) : [],
  ])

  return directorCases(installments, appeals, admissions, enrollments)
}
