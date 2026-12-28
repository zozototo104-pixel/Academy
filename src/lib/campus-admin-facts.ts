import { campusBoundActorMatches,type CampusBoundScope } from './campus-read-binding'
import { campusAdminFields,campusAdminOverviewFields,type CampusAdminField } from './campus-admin-fields'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { isStudyAdmission, pendingAdmissionStatuses } from '@/lib/admission-stats'
import { cutoff } from '@/lib/campus-presence'
import { active as activeProgramsFilter } from '@/lib/campus-publications'
import { campusGazaDayBounds,readSubmittedApplicationDay,readResubmittedApplicationDay,readReviewReadyAfterFeeDay } from './campus-admin-admission-daily'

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
export type CampusAdminFieldRead={status:'ok';counts:Partial<Record<CampusAdminField,number>>}|{status:'not_accessible'|'unavailable'}
export async function readCampusAdminFields(requested:readonly CampusAdminField[],bound?:CampusBoundScope,now=new Date()):Promise<CampusAdminFieldRead>{
  try {
    const user=await getCurrentUser()
    if(!user||user.status!=='ACTIVE'||user.role!=='ADMIN'||
      bound&&(bound.kind!=='account'||!campusBoundActorMatches(bound,user)))return {status:'not_accessible'}
    if(!requested.length||requested.some(field=>!campusAdminFields.includes(field)))return {status:'unavailable'}
    let studyAdmissions:Promise<{status:string}[]>|undefined
    // DOCUMENTS_NEED_REPLACEMENT is not a pendingAdmissionStatus, so it
    // must be read explicitly: filtering the pending set for it could
    // only ever count zero. The unit is admission applications whose
    // documents must be replaced, never individual documents.
    const admissions=()=>studyAdmissions??=db.admissionApplication.findMany({
      where:{status:{in:[...(requested.includes('pendingAdmissions')?pendingAdmissionStatuses:[]),...(requested.includes('documentsNeedReplacement')?['DOCUMENTS_NEED_REPLACEMENT']:[])]}},
      select:{status:true,programRef:{select:{slug:true,category:true}}},
    }).then(rows=>rows.filter(isStudyAdmission))
    // One canonical source per field. Only the requested promises are
    // started, so an unrelated queue failure cannot corrupt this answer.
    const day=campusGazaDayBounds(now)
    let dailySubmissions:ReturnType<typeof readSubmittedApplicationDay>|undefined
    const submissions=()=>dailySubmissions??=readSubmittedApplicationDay(day)
    const today={gte:day.start,lt:day.end}
    const reads:Record<CampusAdminField,()=>Promise<number>>={
      submittedApplicationsToday:async()=> (await submissions()).submittedApplicationsToday,
      submittedAdmissionsToday:async()=> (await submissions()).submittedAdmissionsToday,
      submittedServicesToday:async()=> (await submissions()).submittedServicesToday,
      resubmittedDocumentsToday:()=>readResubmittedApplicationDay(day),
      admissionsReviewReadyAfterFeeToday:()=>readReviewReadyAfterFeeDay(day),
      // Actual intake vs completion timestamps are distinct, not inferred
      // from the current status or generic updatedAt. A future source gap
      // must stay unavailable, never map to an unrelated counter.
      invoicesCreatedToday:()=>db.payment.count({where:{createdAt:today}}),
      paymentProofsReceivedToday:()=>db.paymentProof.count({where:{createdAt:today}}),
      refundRequestsReceivedToday:()=>db.learningCohortRefundRequest.count({where:{createdAt:today}}),
      installmentAppealsReceivedToday:()=>db.tuitionInstallmentAppeal.count({where:{createdAt:today}}),
      paidTransactions:()=>db.payment.count({where:{status:'PAID',refundClaim:null}}),
      paymentsSettledToday:()=>db.payment.count({where:{status:'PAID',paidAt:today}}),
      paymentProofsReviewedToday:()=>db.paymentProof.count({where:{status:{in:['ACCEPTED','REJECTED']},reviewedAt:today}}),
      installmentAppealsDecidedToday:()=>db.tuitionInstallmentAppeal.count({where:{status:{in:['APPROVED','REJECTED']},decidedAt:today}}),
      extensionRequestsReceivedToday:()=>db.programExtensionRequest.count({where:{createdAt:today}}),
      reopenAppealsReceivedToday:()=>db.reopenAppeal.count({where:{createdAt:today}}),
      unitGradeReviewAppealsReceivedToday:()=>db.examAttempt.count({where:{appealedAt:today}}),
      finalGradeReviewAppealsReceivedToday:()=>db.programExamAttempt.count({where:{appealedAt:today}}),
      extensionRequestsDecidedToday:()=>db.programExtensionRequest.count({where:{status:{in:['APPROVED','REJECTED']},decidedAt:today}}),
      reopenAppealsDecidedToday:()=>db.reopenAppeal.count({where:{status:{in:['APPROVED','REJECTED']},decidedAt:today}}),
      unitGradeReviewsCompletedToday:()=>db.examAttempt.count({where:{appealStatus:'REVIEWED',reviewedAt:today}}),
      finalGradeReviewsCompletedToday:()=>db.programExamAttempt.count({where:{appealStatus:'REVIEWED',reviewedAt:today}}),
      campusTicketsReceivedToday:()=>db.humanHandoffRequest.count({where:{source:'CAMPUS',createdAt:today}}),
      campusTicketsClosedToday:()=>db.humanHandoffRequest.count({where:{source:'CAMPUS',status:'CLOSED',closedAt:today}}),
      directorBookingsCreatedToday:()=>db.campusDirectorBooking.count({where:{createdAt:today}}),
      directorRecommendationsReceivedToday:()=>db.campusDirectorRecommendation.count({where:{createdAt:today}}),
      directorRecommendationsDecidedToday:()=>db.campusDirectorRecommendation.count({where:{status:{not:'PENDING'},decidedAt:today}}),
      activeStudents:()=>db.user.count({where:{role:'STUDENT',status:'ACTIVE'}}),
      activeSupervisors:()=>db.user.count({where:{role:'SUPERVISOR',status:'ACTIVE'}}),
      // Same graduation archive rule as enrollmentArchiveMode: CERTIFIED,
      // or COMPLETED with a nonempty issued certificate number.
      graduatedEnrollments:()=>db.enrollment.count({where:{OR:[{status:'CERTIFIED'},{status:'COMPLETED',certificateNo:{not:null},NOT:{certificateNo:''}}]}}),
      openPrograms:()=>db.program.count({where:{...activeProgramsFilter,registrationStatus:'OPEN'}}),
      pendingAdmissions:async()=> (await admissions()).filter(row=>(pendingAdmissionStatuses as readonly string[]).includes(row.status)).length,
      documentsNeedReplacement:async()=> (await admissions()).filter(row=>row.status==='DOCUMENTS_NEED_REPLACEMENT').length,
      unassignedHumanAdmissions:()=>db.admissionApplication.count({where:{supervisorId:null,supervisionMode:{in:['HUMAN','HYBRID']},status:{in:['AWAITING_TUITION','SUPERVISOR_ASSIGNED','THESIS']}}}),
      unpaidInvoices:()=>db.payment.count({where:{status:'UNPAID'}}),
      pendingPaymentProofs:()=>db.paymentProof.count({where:{status:'PENDING'}}),
      verifiedWaiversPendingApproval:()=>db.payment.count({where:{waiverStatus:'VERIFIED',status:'UNPAID'}}),
      pendingRefundRequests:()=>db.learningCohortRefundRequest.count({where:{status:'REQUESTED'}}),
      pendingInstallmentAppeals:()=>db.tuitionInstallmentAppeal.count({where:{status:'PENDING'}}),
      pendingExtensionRequests:()=>db.programExtensionRequest.count({where:{status:'PENDING'}}),
      pendingReopenAppeals:()=>db.reopenAppeal.count({where:{status:'PENDING'}}),
      pendingUnitGradeReviews:()=>db.examAttempt.count({where:{appealStatus:'PENDING'}}),
      pendingFinalGradeReviews:()=>db.programExamAttempt.count({where:{appealStatus:'PENDING'}}),
      submittedLearningPlans:()=>db.programLearningPlan.count({where:{status:'SUBMITTED'}}),
      collectingCohorts:()=>db.learningCohort.count({where:{status:'COLLECTING'}}),
      activeThesisSubmissions:()=>db.thesisSubmission.count({where:{status:{in:['SUBMITTED','NEEDS_REVISION','SCHEDULED']}}}),
      pendingResearchSubmissions:()=>db.academicResearchSubmission.count({where:{status:{in:['SUBMITTED','IN_REVIEW']}}}),
      // Official ACTIVE thesis definition: every status except
      // RESULT_APPROVED, including plan/writing and legacy states.
      thesisFinalStageQueue:()=>db.thesisSubmission.count({where:{status:{in:['SUBMITTED','FINAL_NEEDS_REVISION','SCHEDULED']}}}),
      thesisSubmissionsNotResultApproved:()=>db.thesisSubmission.count({where:{status:{not:'RESULT_APPROVED'}}}),
      // Official research queues are track-specific; never merge them
      // into the narrower submitted/in-review overview counter.
      pendingPublicationResearchSubmissions:()=>db.academicResearchSubmission.count({where:{track:'PUBLICATION',status:'SUBMITTED'}}),
      pendingPeerReviewResearchSubmissions:()=>db.academicResearchSubmission.count({where:{track:'PEER_REVIEW',status:{in:['AWAITING_REVIEW_FEE','IN_REVIEW','REVISIONS_REQUIRED']}}}),
      openCampusTickets:()=>db.humanHandoffRequest.count({where:{source:'CAMPUS',status:{not:'CLOSED'}}}),
      activeCampusVisitors:()=>db.campusPresence.count({where:{room:'visit',updatedAt:{gte:cutoff()}}}),
      activeDirectorBookings:()=>db.campusDirectorBooking.count({where:{state:{in:['BOOKED','IN_SESSION']}}}),
      pendingDirectorRecommendations:()=>db.campusDirectorRecommendation.count({where:{status:'PENDING'}}),
    }
    const result=await Promise.all([...new Set(requested)].map(async key=>[key,await reads[key]()] as const))
    if(bound&&!campusBoundActorMatches(bound,await getCurrentUser()))return {status:'not_accessible'}
    return {status:'ok',counts:Object.fromEntries(result)}
  }catch{return {status:'unavailable'}}
}
/** Existing admin summary continues to use the same official counts. */
export async function readCampusAdminFacts():Promise<CampusAdminRead>{
  const read=await readCampusAdminFields(campusAdminOverviewFields)
  return read.status==='ok'?{status:'ok',counts:read.counts as CampusAdminCounts}:{status:read.status}
}
