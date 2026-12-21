import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { isStudyAdmission, pendingAdmissionStatuses } from '@/lib/admission-stats'
import { cutoff } from '@/lib/campus-presence'
import { active as activeProgramsFilter } from '@/lib/campus-publications'

export type CampusAdminCounts = Readonly<{
  activeStudents: number
  activeSupervisors: number
  graduatedEnrollments: number
  openPrograms: number
  pendingAdmissions: number
  documentsNeedReplacement: number
  unassignedHumanAdmissions: number
  unpaidInvoices: number
  pendingPaymentProofs: number
  verifiedWaiversPendingApproval: number
  pendingRefundRequests: number
  pendingInstallmentAppeals: number
  pendingExtensionRequests: number
  pendingReopenAppeals: number
  pendingUnitGradeReviews: number
  pendingFinalGradeReviews: number
  submittedLearningPlans: number
  collectingCohorts: number
  activeThesisSubmissions: number
  pendingResearchSubmissions: number
  openCampusTickets: number
  activeCampusVisitors: number
  activeDirectorBookings: number
  pendingDirectorRecommendations: number
}>

export type CampusAdminRead =
  | { status: 'ok'; counts: CampusAdminCounts }
  | { status: 'not_accessible' }
  | { status: 'unavailable' }

/**
 * Official read-only operational queue counts for an active ADMIN session.
 * Zero PII, zero raw text/subjects, zero keys or credentials.
 */
export async function readCampusAdminFacts(): Promise<CampusAdminRead> {
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || user.role !== 'ADMIN') {
      return { status: 'not_accessible' }
    }

    const [
      activeStudents,
      activeSupervisors,
      graduatedEnrollments,
      openPrograms,
      pendingAdmissionRows,
      unassignedHumanAdmissions,
      unpaidInvoices,
      pendingPaymentProofs,
      verifiedWaiversPendingApproval,
      pendingRefundRequests,
      pendingInstallmentAppeals,
      pendingExtensionRequests,
      pendingReopenAppeals,
      pendingUnitGradeReviews,
      pendingFinalGradeReviews,
      submittedLearningPlans,
      collectingCohorts,
      activeThesisSubmissions,
      pendingResearchSubmissions,
      openCampusTickets,
      activeCampusVisitors,
      activeDirectorBookings,
      pendingDirectorRecommendations,
    ] = await Promise.all([
      db.user.count({ where: { role: 'STUDENT', status: 'ACTIVE' } }),
      db.user.count({ where: { role: 'SUPERVISOR', status: 'ACTIVE' } }),
      db.enrollment.count({ where: { status: 'COMPLETED', certificateNo: { not: null } } }),
      db.program.count({ where: { ...activeProgramsFilter, registrationStatus: 'OPEN' } }),
      db.admissionApplication.findMany({
        where: { status: { in: pendingAdmissionStatuses } },
        select: { status: true, programRef: { select: { slug: true, category: true } } },
      }),
      db.admissionApplication.count({
        where: {
          supervisorId: null,
          supervisionMode: { in: ['HUMAN', 'HYBRID'] },
          status: { in: ['AWAITING_TUITION', 'SUPERVISOR_ASSIGNED', 'THESIS'] },
        },
      }),
      db.payment.count({ where: { status: 'UNPAID' } }),
      db.paymentProof.count({ where: { status: 'PENDING' } }),
      db.payment.count({ where: { waiverStatus: 'VERIFIED', status: 'UNPAID' } }),
      db.learningCohortRefundRequest.count({ where: { status: 'REQUESTED' } }),
      db.tuitionInstallmentAppeal.count({ where: { status: 'PENDING' } }),
      db.programExtensionRequest.count({ where: { status: 'PENDING' } }),
      db.reopenAppeal.count({ where: { status: 'PENDING' } }),
      db.examAttempt.count({ where: { appealStatus: 'PENDING' } }),
      db.programExamAttempt.count({ where: { appealStatus: 'PENDING' } }),
      db.programLearningPlan.count({ where: { status: 'SUBMITTED' } }),
      db.learningCohort.count({ where: { status: 'COLLECTING' } }),
      db.thesisSubmission.count({ where: { status: { in: ['SUBMITTED', 'NEEDS_REVISION', 'SCHEDULED'] } } }),
      db.academicResearchSubmission.count({ where: { status: { in: ['SUBMITTED', 'IN_REVIEW'] } } }),
      db.humanHandoffRequest.count({ where: { source: 'CAMPUS', status: { not: 'CLOSED' } } }),
      db.campusPresence.count({ where: { room: 'visit', updatedAt: { gte: cutoff() } } }),
      db.campusDirectorBooking.count({ where: { state: { in: ['BOOKED', 'IN_SESSION'] } } }),
      db.campusDirectorRecommendation.count({ where: { status: 'PENDING' } }),
    ])

    const studyAdmissions = pendingAdmissionRows.filter(isStudyAdmission)
    const pendingAdmissions = studyAdmissions.length
    const documentsNeedReplacement = studyAdmissions.filter((row) => row.status === 'DOCUMENTS_NEED_REPLACEMENT').length

    return {
      status: 'ok',
      counts: {
        activeStudents,
        activeSupervisors,
        graduatedEnrollments,
        openPrograms,
        pendingAdmissions,
        documentsNeedReplacement,
        unassignedHumanAdmissions,
        unpaidInvoices,
        pendingPaymentProofs,
        verifiedWaiversPendingApproval,
        pendingRefundRequests,
        pendingInstallmentAppeals,
        pendingExtensionRequests,
        pendingReopenAppeals,
        pendingUnitGradeReviews,
        pendingFinalGradeReviews,
        submittedLearningPlans,
        collectingCohorts,
        activeThesisSubmissions,
        pendingResearchSubmissions,
        openCampusTickets,
        activeCampusVisitors,
        activeDirectorBookings,
        pendingDirectorRecommendations,
      },
    }
  } catch {
    return { status: 'unavailable' }
  }
}
