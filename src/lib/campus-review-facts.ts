import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { supervisorAppealScope } from '@/lib/supervisor-appeal-scope'
import { isVerifiedStudent, studentPaymentOwnershipWhere } from '@/lib/student-record-ownership'
import { excludeTrainerPayments } from '@/lib/trainer-portal-scope'

const LIMIT = 10

type StudentReopenAppealFact = Readonly<{
  semester: number
  status: string
  decisionDeadline: string
}>

type StudentExtensionRequestFact = Readonly<{
  semester: number | null
  status: string
  requestedDays: number
  grantedDays: number | null
  validUntil: string | null
}>

export type CampusStudentReviews = Readonly<{
  reopenAppeals: StudentReopenAppealFact[]
  unitGradeReviewsPending: number
  unitGradeReviewsReviewed: number
  finalGradeReviewsPending: number
  finalGradeReviewsReviewed: number
  extensionRequests: StudentExtensionRequestFact[]
  paymentProofsPending: number
  paymentProofsRejected: number
  directorBookingsActive: number
  directorRecommendationsPending: number
  directorRecommendationsDecided: number
}>

export type CampusSupervisorReviewCounts = Readonly<{
  pendingReopenAppeals: number
  pendingUnitGradeReviews: number
  pendingFinalGradeReviews: number
  submittedTheses: number
  directorBookingsActive: number
}>

export type CampusAdminReviewCounts = Readonly<{
  reopenAppeals: number
  unitGradeReviews: number
  finalGradeReviews: number
  extensionRequests: number
  paymentProofs: number
  refundRequests: number
  installmentAppeals: number
  campusTickets: number
  directorRecommendations: number
}>

export type CampusReviewRead =
  | {
      status: 'ok'
      role: 'STUDENT'
      scope: 'account' | 'program'
      reviews: CampusStudentReviews
      truncated: { reopenAppeals: boolean; extensionRequests: boolean }
    }
  | {
      status: 'ok'
      role: 'SUPERVISOR'
      scope: 'account' | 'program'
      counts: CampusSupervisorReviewCounts
    }
  | {
      status: 'ok'
      role: 'ADMIN'
      scope: 'platform'
      counts: CampusAdminReviewCounts
    }
  | { status: 'not_accessible' }
  | { status: 'unavailable' }

/**
 * Official role-scoped review/appeal status reader.
 * Never returns private reason text, decision notes, admin notes, or recommendation rationales.
 */
export async function readCampusReviewFacts(programId?: string): Promise<CampusReviewRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) {
    return { status: 'not_accessible' }
  }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE') {
      return { status: 'not_accessible' }
    }

    if (user.role === 'STUDENT') {
      if (!isVerifiedStudent(user)) return { status: 'not_accessible' }

      const paymentOwnerFilter = {
        AND: [
          studentPaymentOwnershipWhere(user),
          excludeTrainerPayments,
          { OR: [{ userId: null }, { userId: user.id }] },
          ...(programId
            ? [
                {
                  OR: [
                    { admission: { is: { userId: user.id, programId } } },
                    { enrollment: { is: { userId: user.id, programId } } },
                  ],
                },
              ]
            : []),
        ],
      }

      const [
        reopenRows,
        unitGradeReviewsPending,
        unitGradeReviewsReviewed,
        finalGradeReviewsPending,
        finalGradeReviewsReviewed,
        extensionRows,
        paymentProofsPending,
        paymentProofsRejected,
        directorBookingsActive,
        directorRecommendationsPending,
        directorRecommendationsDecided,
      ] = await Promise.all([
        db.reopenAppeal.findMany({
          where: { userId: user.id, ...(programId ? { programId } : {}) },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: LIMIT + 1,
          select: { semester: true, status: true, decisionDeadline: true },
        }),
        db.examAttempt.count({
          where: {
            userId: user.id,
            appealStatus: 'PENDING',
            ...(programId ? { exam: { unit: { programId } } } : {}),
          },
        }),
        db.examAttempt.count({
          where: {
            userId: user.id,
            appealStatus: 'REVIEWED',
            ...(programId ? { exam: { unit: { programId } } } : {}),
          },
        }),
        db.programExamAttempt.count({
          where: {
            userId: user.id,
            appealStatus: 'PENDING',
            ...(programId ? { exam: { programId } } : {}),
          },
        }),
        db.programExamAttempt.count({
          where: {
            userId: user.id,
            appealStatus: 'REVIEWED',
            ...(programId ? { exam: { programId } } : {}),
          },
        }),
        db.programExtensionRequest.findMany({
          where: { userId: user.id, ...(programId ? { programId } : {}) },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: LIMIT + 1,
          select: {
            semester: true,
            status: true,
            requestedDays: true,
            grantedDays: true,
            validUntil: true,
          },
        }),
        db.paymentProof.count({
          where: { status: 'PENDING', payment: { is: paymentOwnerFilter } },
        }),
        db.paymentProof.count({
          where: { status: 'REJECTED', payment: { is: paymentOwnerFilter } },
        }),
        db.campusDirectorBooking.count({
          where: { ownerId: user.id, state: { in: ['BOOKED', 'IN_SESSION'] } },
        }),
        db.campusDirectorRecommendation.count({
          where: {
            ownerId: user.id,
            status: 'PENDING',
            ...(programId ? { programId } : {}),
          },
        }),
        db.campusDirectorRecommendation.count({
          where: {
            ownerId: user.id,
            status: { in: ['APPROVED_NOT_EXECUTED', 'EXECUTED', 'REJECTED'] },
            ...(programId ? { programId } : {}),
          },
        }),
      ])

      return {
        status: 'ok',
        role: 'STUDENT',
        scope: programId ? 'program' : 'account',
        reviews: {
          reopenAppeals: reopenRows.slice(0, LIMIT).map((row) => ({
            semester: row.semester,
            status: row.status,
            decisionDeadline: row.decisionDeadline.toISOString(),
          })),
          unitGradeReviewsPending,
          unitGradeReviewsReviewed,
          finalGradeReviewsPending,
          finalGradeReviewsReviewed,
          extensionRequests: extensionRows.slice(0, LIMIT).map((row) => ({
            semester: row.semester,
            status: row.status,
            requestedDays: row.requestedDays,
            grantedDays: row.grantedDays,
            validUntil: row.validUntil ? row.validUntil.toISOString() : null,
          })),
          paymentProofsPending,
          paymentProofsRejected,
          directorBookingsActive,
          directorRecommendationsPending,
          directorRecommendationsDecided,
        },
        truncated: {
          reopenAppeals: reopenRows.length > LIMIT,
          extensionRequests: extensionRows.length > LIMIT,
        },
      }
    }

    if (user.role === 'SUPERVISOR') {
      const rawScope = await supervisorAppealScope(user)
      const allPairs = rawScope && 'OR' in rawScope && Array.isArray(rawScope.OR) ? rawScope.OR : []
      const pairs = programId ? allPairs.filter((pair) => pair.programId === programId) : allPairs
      if (programId && !pairs.length) {
        return { status: 'not_accessible' }
      }

      const directorBookingsActive = await db.campusDirectorBooking.count({
        where: { ownerId: user.id, state: { in: ['BOOKED', 'IN_SESSION'] } },
      })

      if (!pairs.length) {
        return {
          status: 'ok',
          role: 'SUPERVISOR',
          scope: programId ? 'program' : 'account',
          counts: {
            pendingReopenAppeals: 0,
            pendingUnitGradeReviews: 0,
            pendingFinalGradeReviews: 0,
            submittedTheses: 0,
            directorBookingsActive,
          },
        }
      }

      const [pendingReopenAppeals, pendingUnitGradeReviews, pendingFinalGradeReviews, submittedTheses] =
        await Promise.all([
          db.reopenAppeal.count({ where: { status: 'PENDING', OR: pairs } }),
          db.examAttempt.count({
            where: {
              appealStatus: 'PENDING',
              OR: pairs.map(({ userId, programId: pid }) => ({ userId, exam: { unit: { programId: pid } } })),
            },
          }),
          db.programExamAttempt.count({
            where: {
              appealStatus: 'PENDING',
              OR: pairs.map(({ userId, programId: pid }) => ({ userId, exam: { programId: pid } })),
            },
          }),
          db.thesisSubmission.count({
            where: { status: 'SUBMITTED', admission: { is: { OR: pairs } } },
          }),
        ])

      return {
        status: 'ok',
        role: 'SUPERVISOR',
        scope: programId ? 'program' : 'account',
        counts: {
          pendingReopenAppeals,
          pendingUnitGradeReviews,
          pendingFinalGradeReviews,
          submittedTheses,
          directorBookingsActive,
        },
      }
    }

    if (user.role === 'ADMIN') {
      const [
        reopenAppeals,
        unitGradeReviews,
        finalGradeReviews,
        extensionRequests,
        paymentProofs,
        refundRequests,
        installmentAppeals,
        campusTickets,
        directorRecommendations,
      ] = await Promise.all([
        db.reopenAppeal.count({ where: { status: 'PENDING' } }),
        db.examAttempt.count({ where: { appealStatus: 'PENDING' } }),
        db.programExamAttempt.count({ where: { appealStatus: 'PENDING' } }),
        db.programExtensionRequest.count({ where: { status: 'PENDING' } }),
        db.paymentProof.count({ where: { status: 'PENDING' } }),
        db.learningCohortRefundRequest.count({ where: { status: 'REQUESTED' } }),
        db.tuitionInstallmentAppeal.count({ where: { status: 'PENDING' } }),
        db.humanHandoffRequest.count({ where: { source: 'CAMPUS', status: { not: 'CLOSED' } } }),
        db.campusDirectorRecommendation.count({ where: { status: 'PENDING' } }),
      ])

      return {
        status: 'ok',
        role: 'ADMIN',
        scope: 'platform',
        counts: {
          reopenAppeals,
          unitGradeReviews,
          finalGradeReviews,
          extensionRequests,
          paymentProofs,
          refundRequests,
          installmentAppeals,
          campusTickets,
          directorRecommendations,
        },
      }
    }

    return { status: 'not_accessible' }
  } catch {
    return { status: 'unavailable' }
  }
}

import {campusStudentScopeAllows,campusBoundPaymentOwnerWhere} from './campus-record-scope'
import type {CampusBoundScope} from './campus-read-binding'
import type {CampusStudentReviewTarget} from './campus-review-target'
export type CampusBoundReviewRead =
  | {status:'ok';facts:string[]}
  | {status:'not_accessible'|'unavailable'|'clarify'}
/** One official family per clause, current owned record IDs only. No
 * scores, reasons, feedback or notes, and no cross-program proof count. */
export async function readCampusStudentReviewTarget(target:CampusStudentReviewTarget,scope:CampusBoundScope):Promise<CampusBoundReviewRead>{
  try{
    const user=await getCurrentUser(),programId=scope.programId
    if(!user||!isVerifiedStudent(user)||!campusStudentScopeAllows(scope,user,programId))return {status:'not_accessible'}
    const currentEnrollments=()=>db.enrollment.findMany({
      where:{id:{in:[...scope.enrollmentIds]},userId:user.id,...(programId?{programId}:{})},
      select:{id:true,programId:true},
    })
    // Grade attempts have no enrollment FK; require current verified
    // enrollment/program intersection before reading those attempt rows.
    const {family,semester,count,collection,state}=target
    const usesEnrollment=family!=='proof'
    const rows=usesEnrollment?await currentEnrollments():[]
    if(usesEnrollment&&scope.kind==='programme'&&!rows.length)return {status:'not_accessible'}
    const ids=rows.map(row=>row.id)
    const programs=[...new Set(rows.map(row=>row.programId))]
    const ownership={userId:user.id,OR:rows.map(row=>({enrollmentId:row.id,programId:row.programId})),...(state?{status:state}:{})}
    if(semester===null&&family!=='extension')return {status:'clarify'}
    const reopenWhere={...ownership,...(typeof semester==='number'?{semester}:{})}
    const extensionWhere={...ownership,...(semester!==undefined?{semester}:{})}
    let facts:string[]=[]
    const statusLabel:Record<string,string>={PENDING:'بانتظار القرار',APPROVED:'مقبول',REJECTED:'مرفوض',ARCHIVED:'مؤرشف',ACCEPTED:'مقبول',REVIEWED:'تمت مراجعته'}
    if(count&&(family==='reopen'||family==='extension')){
      const total=ids.length?await (family==='reopen'?db.reopenAppeal.count({where:reopenWhere}):db.programExtensionRequest.count({where:extensionWhere})):0
      facts=[(family==='reopen'?'التماسات إعادة الفتح':'طلبات التمديد')+(state?' بحالة '+statusLabel[state]:'')+': '+total]
    }else if(family==='reopen'&&ids.length){
      const records=await db.reopenAppeal.findMany({where:reopenWhere,orderBy:[{createdAt:'desc'},{id:'desc'}],take:LIMIT+1,
        select:{semester:true,status:true,decisionDeadline:true}})
      if(!collection&&records.length>1)return {status:'clarify'}
      facts=records.slice(0,LIMIT).map(row=>'التماس إعادة فتح للفصل '+row.semester+': '+(statusLabel[row.status]??'حالة غير معروفة')+'، آخر موعد مسجل للقرار '+row.decisionDeadline.toISOString())
      if(records.length>LIMIT)facts.push('هذه أحدث السجلات المعروضة فقط، وقد توجد طلبات أخرى.')
    }else if(family==='extension'&&ids.length){
      const records=await db.programExtensionRequest.findMany({where:extensionWhere,orderBy:[{createdAt:'desc'},{id:'desc'}],take:LIMIT+1,
        select:{semester:true,status:true,requestedDays:true,grantedDays:true,validUntil:true}})
      if(!collection&&records.length>1)return {status:'clarify'}
      facts=records.slice(0,LIMIT).map(row=>'طلب تمديد'+(row.semester===null?' للبرنامج':' للفصل '+row.semester)+': '+(statusLabel[row.status]??'حالة غير معروفة')+'، المطلوب '+row.requestedDays+' يومًا'+(row.grantedDays===null?'':'، الممنوح '+row.grantedDays+' يومًا')+(row.validUntil?'، حتى '+row.validUntil.toISOString():''))
      if(records.length>LIMIT)facts.push('هذه أحدث السجلات المعروضة فقط، وقد توجد طلبات أخرى.')
    }else if((family==='unit-grade'||family==='final-grade')&&programs.length){
      const statuses=(state?[state]:['PENDING','REVIEWED'])
      const counts=await Promise.all(statuses.map(appealStatus=>family==='unit-grade'
        ?db.examAttempt.count({where:{userId:user.id,appealStatus,exam:{unit:{programId:{in:programs},...(typeof semester==='number'?{semester}:{})}}}})
        :db.programExamAttempt.count({where:{userId:user.id,appealStatus,exam:{programId:{in:programs},...(typeof semester==='number'?{semester}:{})}}})))
      if(!collection&&counts.reduce((a,b)=>a+b,0)>1)return {status:'clarify'}
      facts=['مراجعات '+(family==='unit-grade'?'نتائج الوحدات':'نتائج امتحانات البرنامج')+': '+statuses.map((value,i)=>counts[i]+' '+(value==='PENDING'?'بانتظار القرار':'تمت مراجعتها')).join('، ')]
    }else if(family==='proof'){
      const payment={is:campusBoundPaymentOwnerWhere(scope,user,programId)}
      const statuses=state?[state]:['PENDING','REJECTED','ACCEPTED']
      // Programme scope already requires each non-null link to that programme.
      // Account scope may contain several programmes: never count a proof
      // attached to conflicting links just because both happen to be owned.
      const proofRows=await db.paymentProof.findMany({where:{status:{in:statuses},payment},select:{
        status:true,payment:{select:{admission:{select:{programId:true}},enrollment:{select:{programId:true}}}},
      }})
      const matches=proofRows.filter(row=>{
        const a=row.payment.admission?.programId,e=row.payment.enrollment?.programId
        return !(a&&e&&a!==e)
      })
      const counts=statuses.map(status=>matches.filter(row=>row.status===status).length)
      if(!collection&&counts.reduce((a,b)=>a+b,0)>1)return {status:'clarify'}
      facts=['إثباتات دفعك: '+statuses.map((value,i)=>counts[i]+' '+(value==='PENDING'?'بانتظار المراجعة':value==='REJECTED'?'مرفوضة':'مقبولة')).join('، ')+'؛ قبول الإثبات لا يثبت سداد الفاتورة.']
    }
    const fresh=await getCurrentUser()
    if(!fresh||!isVerifiedStudent(fresh)||!campusStudentScopeAllows(scope,fresh,programId))return {status:'not_accessible'}
    if(usesEnrollment){
      const key=(list:typeof rows)=>JSON.stringify(list.map(row=>[row.id,row.programId]).sort())
      if(key(await currentEnrollments())!==key(rows))return {status:'unavailable'}
    }
    return {status:'ok',facts}
  }catch{return {status:'unavailable'}}
}
