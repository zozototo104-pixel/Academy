import type { Prisma } from '@prisma/client'
import type {CampusBoundScope} from './campus-read-binding'
import {db} from './db'
import {directorCases,directorPreviewEnabled} from './campus-director-eligibility'
import {isVerifiedStudent,studentAdmissionOwnershipWhere} from './student-record-ownership'

export type DirectorApplicant = Parameters<typeof studentAdmissionOwnershipWhere>[0]

type DirectorCaseReader = Pick<Prisma.TransactionClient,
  'admissionApplication'|'enrollment'|'tuitionInstallmentAppeal'|'reopenAppeal'|
  'lectureSeries'|'user'|'unit'|'program'|'supervisorUnitProposal'|'examAttempt'|'programExamAttempt'|'exceptionalReview'>

export function directorAcademicPreviewEnabled(env:NodeJS.ProcessEnv = process.env){
  return directorPreviewEnabled({VERCEL_ENV:env.VERCEL_ENV,AACT_CAMPUS_DIRECTOR_QA:env.AACT_CAMPUS_DIRECTOR_QA}) &&
    env.AACT_CAMPUS_DIRECTOR_ACADEMIC_QA==='true'
}

export function directorMayOwnCase(actor:DirectorApplicant & {status:string}){
  return actor.status==='ACTIVE' && (isVerifiedStudent(actor) ||
    (directorAcademicPreviewEnabled() && actor.role==='SUPERVISOR' && !!actor.emailVerifiedAt && !!actor.email.trim()))
}

async function supervisorCases(actor:DirectorApplicant,dbRead:DirectorCaseReader,bound?:CampusBoundScope){
  if(!directorAcademicPreviewEnabled()||!actor.emailVerifiedAt||!actor.email.trim())return []
  // The proposal reader revalidates the official supervisor scope. Intersect
  // it with the same active request's transaction snapshot, not a supplied program.
  const [admissions,series]=await Promise.all([
    dbRead.admissionApplication.findMany({
      where:{supervisorId:actor.id,programId:bound?.programId??{not:null}},select:{programId:true},distinct:['programId'],
    }),
    dbRead.lectureSeries.findMany({
      where:{supervisorId:actor.id,cohortId:null,...(bound?.programId?{programId:bound.programId}:{})},select:{programId:true},distinct:['programId'],
    }),
  ])
  const allowed=new Set([...admissions,...series].flatMap(row=>row.programId?[row.programId]:[]))
  if(!allowed.size)return []
  const {readRejectedUnitProposals}=await import('./campus-director-academic-evidence')
  const cases=(await Promise.all([...allowed].map(programId=>readRejectedUnitProposals(actor.id,programId,dbRead)))).flat()
  const recent=cases.sort((a,b)=>+b.caseDecidedAt-+a.caseDecidedAt||b.caseId.localeCompare(a.caseId)).slice(0,25)
  if(!recent.length)return []
  const [proposals,programs]=await Promise.all([
    dbRead.supervisorUnitProposal.findMany({
      where:{id:{in:recent.map(row=>row.caseId)},supervisorId:actor.id,status:'REJECTED'},
      select:{id:true,title:true,programId:true,resolvedAt:true},
    }),
    dbRead.program.findMany({where:{id:{in:[...new Set(recent.map(row=>row.programId))]}},select:{id:true,titleAr:true}}),
  ])
  return recent.flatMap(row=>{
    const proposal=proposals.find(p=>p.id===row.caseId&&p.programId===row.programId&&p.resolvedAt?.getTime()===row.caseDecidedAt.getTime())
    const program=programs.find(p=>p.id===row.programId)
    return proposal&&program?[{
      caseId:row.caseId,type:row.caseType,programId:row.programId,decidedAt:row.caseDecidedAt.toISOString(),
      caseTitle:proposal.title,programTitle:program.titleAr,
    }]:[]
  })
}

export async function readDirectorCases(actor:DirectorApplicant,dbRead:DirectorCaseReader=db,bound?:CampusBoundScope) {
  if(actor.role==='SUPERVISOR')return supervisorCases(actor,dbRead,bound)
  if(!isVerifiedStudent(actor))return []
  const [admissions, enrollments] = await Promise.all([
    dbRead.admissionApplication.findMany({
      where: {...studentAdmissionOwnershipWhere(actor),...(bound?{id:{in:[...bound.admissionIds]}}:{}),...(bound?.programId?{programId:bound.programId}:{})},
      select: { id: true, programId: true },
    }),
    dbRead.enrollment.findMany({ where: { userId: actor.id, ...(bound?{id:{in:[...bound.enrollmentIds]}}:{}),...(bound?.programId?{programId:bound.programId}:{}) }, select: { id: true, programId: true } }),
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

/**
 * Targeted official-version check for one booking case (caseId + type +
 * decidedAt), owner-scoped. This never reads the account's other files and
 * never widens a bound scope: it only proves which programme this exact
 * case version belongs to, or returns null when that cannot be proven
 * (missing, foreign, or superseded by a newer decision in the same scope).
 */
export async function readDirectorCaseVersion(
  actor:DirectorApplicant,
  booking:{caseId:string;caseType:string;caseDecidedAt:Date},
  dbRead:DirectorCaseReader=db,
):Promise<{programId:string|null}|null> {
  const {caseId,caseType,caseDecidedAt}=booking
  if(actor.role==='SUPERVISOR'){
    if(caseType!=='UNIT_PROPOSAL_REJECTED'||!directorAcademicPreviewEnabled()||!actor.emailVerifiedAt||!actor.email.trim())return null
    const proposal=await dbRead.supervisorUnitProposal.findFirst({
      where:{id:caseId,supervisorId:actor.id,status:'REJECTED',resolvedAt:caseDecidedAt},
      select:{programId:true},
    })
    if(!proposal)return null
    const {readDirectorAcademicEvidence}=await import('./campus-director-academic-evidence')
    const evidence=await readDirectorAcademicEvidence({source:'UNIT_PROPOSAL',ownerId:actor.id,programId:proposal.programId,caseId,caseDecidedAt},dbRead)
    return evidence?.rejection?.caseId===caseId&&evidence.rejection.caseType===caseType?{programId:proposal.programId}:null
  }
  if(!isVerifiedStudent(actor))return null
  if(caseType==='INSTALLMENT_REJECTED'){
    const appeal=await dbRead.tuitionInstallmentAppeal.findFirst({
      where:{id:caseId,userId:actor.id,status:'REJECTED',decidedAt:caseDecidedAt},
      select:{programId:true,admissionId:true},
    })
    if(!appeal)return null
    const [admission,latest]=await Promise.all([
      dbRead.admissionApplication.findFirst({
        where:{...studentAdmissionOwnershipWhere(actor),id:appeal.admissionId},
        select:{programId:true},
      }),
      dbRead.tuitionInstallmentAppeal.findFirst({
        where:{userId:actor.id,admissionId:appeal.admissionId},
        orderBy:[{createdAt:'desc'},{id:'desc'}],select:{id:true,status:true,decidedAt:true,programId:true},
      }),
    ])
    if(!admission||admission.programId!==appeal.programId||(latest?.id!==caseId||latest.status!=='REJECTED'||latest.decidedAt?.getTime()!==caseDecidedAt.getTime()||latest.programId!==appeal.programId))return null
    return {programId:appeal.programId}
  }
  if(caseType==='REOPEN_REJECTED'){
    const appeal=await dbRead.reopenAppeal.findFirst({
      where:{id:caseId,userId:actor.id,status:'REJECTED',decidedAt:caseDecidedAt},
      select:{programId:true,enrollmentId:true,semester:true,unitId:true},
    })
    if(!appeal)return null
    const [enrollment,latest]=await Promise.all([
      dbRead.enrollment.findFirst({
        where:{id:appeal.enrollmentId,userId:actor.id},select:{programId:true},
      }),
      dbRead.reopenAppeal.findFirst({
        where:{userId:actor.id,enrollmentId:appeal.enrollmentId,
          semester:appeal.semester,unitId:appeal.unitId},
        orderBy:[{createdAt:'desc'},{id:'desc'}],select:{id:true,status:true,decidedAt:true,programId:true},
      }),
    ])
    if(!enrollment||enrollment.programId!==appeal.programId||(latest?.id!==caseId||latest.status!=='REJECTED'||latest.decidedAt?.getTime()!==caseDecidedAt.getTime()||latest.programId!==appeal.programId))return null
    return {programId:appeal.programId}
  }
  return null
}
