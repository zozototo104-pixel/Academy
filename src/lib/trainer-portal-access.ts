import { db } from '@/lib/db'
import { studentAdmissionOwnershipWhere } from '@/lib/student-record-ownership'
import { trainerApplicationWhere, trainerDefaultLanding } from '@/lib/trainer-portal-scope'

export async function trainerPortalIsDefault(user: Parameters<typeof trainerApplicationWhere>[0]) {
  if (user.role !== 'STUDENT' || !user.emailVerifiedAt) return false
  const trainer = await db.agentApplication.findFirst({ where: trainerApplicationWhere(user), select: { id: true } })
  if (!trainer) return false
  const [enrollment, admission] = await Promise.all([
    db.enrollment.findFirst({ where: { userId: user.id }, select: { id: true } }),
    db.admissionApplication.findFirst({ where: studentAdmissionOwnershipWhere(user), select: { id: true } }),
  ])
  return trainerDefaultLanding(true, Boolean(enrollment), Boolean(admission))
}
