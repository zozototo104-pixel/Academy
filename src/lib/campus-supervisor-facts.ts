import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { supervisorAppealScope } from '@/lib/supervisor-appeal-scope'
import { staffLectureScope,countAssignedUnpaidInvoices } from '@/lib/campus-staff'
import { isLecturesEnabledForProgram } from '@/lib/lectures/config'
import { campusBoundActorMatches,campusSupervisorRosterDigest,type CampusBoundScope } from './campus-read-binding'
import type {CampusSupervisorField} from './campus-supervisor-fields'
import { enrollmentArchiveMode, OPEN_ENROLLMENT_STATUSES, studyPeriodFields } from '@/lib/enrollment-status'

const STUDENT_LIMIT = 15
const THESIS_LIMIT = 10
const LECTURE_LIMIT = 8

type AssignedStudentFact = Readonly<{
  studentName: string
  programTitle: string
  studyState: 'CURRENT' | 'GRADUATED' | 'EXPIRED'
  completedUnitsCount: number
}>

type AssignedThesisFact = Readonly<{
  studentName: string
  programTitle: string
  title: string
  status: string
  defenseDate: string | null
}>

type StaffLectureFact = Readonly<{
  title: string
  startsAt: string
  endsAt: string
  status: 'SCHEDULED' | 'LIVE'
}>

export type CampusSupervisorSummary = Readonly<{
  currentStudents: number
  currentEnrollments: number
  graduatedEnrollments: number
  expiredEnrollments: number
  pendingAssignments: number
  pendingUnitGradeReviews: number
  pendingFinalGradeReviews: number
  pendingReopenAppeals: number
  pendingOfficeRequests: number
  assignedTheses: number
  upcomingLectures: number
}>

export type CampusSupervisorRead =
  | {
      status: 'ok'
      scope: 'account' | 'program'
      summary: CampusSupervisorSummary
      students: AssignedStudentFact[]
      theses: AssignedThesisFact[]
      lectures: StaffLectureFact[]
      truncated: { students: boolean; theses: boolean; lectures: boolean }
    }
  | { status: 'not_accessible' }
  | { status: 'unavailable' }

function safeArrayLength(raw: string | null | undefined): number {
  if (!raw) return 0
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string').length : 0
  } catch {
    return 0
  }
}

type AssignedPair={userId:string;programId:string}
async function assignedPairs(user:{id:string;role:string},programId?:string):Promise<AssignedPair[]>{
  const scope=await supervisorAppealScope(user)
  const pairs=scope&&'OR' in scope&&Array.isArray(scope.OR)?scope.OR:[]
  return programId?pairs.filter(p=>p.programId===programId):pairs
}
const enrollmentStates=async(pairs:AssignedPair[],now:Date)=>{
  const rows=pairs.length?await db.enrollment.findMany({
    where:{OR:pairs,status:{in:[...OPEN_ENROLLMENT_STATUSES,'EXPIRED']}},
    select:{userId:true,status:true,createdAt:true,academicStartedAt:true,renewedUntil:true,extensionDays:true,certificateNo:true,program:{select:studyPeriodFields}},
  }):[]
  const current=new Set<string>()
  let currentEnrollments=0,graduatedEnrollments=0,expiredEnrollments=0
  for(const row of rows){
    const state=enrollmentArchiveMode(row,now)
    if(state==='GRADUATED')graduatedEnrollments++
    else if(state==='EXPIRED')expiredEnrollments++
    else {currentEnrollments++;current.add(row.userId)}
  }
  return {currentStudents:current.size,currentEnrollments,graduatedEnrollments,expiredEnrollments}
}
export {enrollmentStates as countAssignedEnrollmentStates}
export async function campusSupervisorRosterMatches(scope:CampusBoundScope,user:{id:string;role:string}):Promise<boolean>{
  if(scope.role!=='SUPERVISOR'||!scope.supervisorRosterDigest)return false
  return scope.supervisorRosterDigest===campusSupervisorRosterDigest(await assignedPairs(user))
}
export type CampusSupervisorFieldRead={status:'ok';counts:Partial<Record<CampusSupervisorField,number>>}|{status:'not_accessible'|'unavailable'}
/** Read only requested authoritative fields. Counts are not bounded by
 * preview-list length. A roster change during a read is not an empty roster. */
export async function readCampusSupervisorFields(requested:readonly CampusSupervisorField[],bound:CampusBoundScope):Promise<CampusSupervisorFieldRead>{
  try{
    const user=await getCurrentUser()
    if(bound.kind==='public'||bound.role!=='SUPERVISOR'||!campusBoundActorMatches(bound,user))return {status:'not_accessible'}
    if(!user||!requested.length)return {status:'unavailable'}
    const allPairs=await assignedPairs(user)
    const before=campusSupervisorRosterDigest(allPairs),now=new Date()
    const pairs=bound.kind==='programme'?allPairs.filter(p=>p.programId===bound.programId):allPairs
    if(bound.kind==='programme'&&(!pairs.length||requested.some(field=>field==='pendingOfficeRequests'||field==='pendingAppointmentRequests'||field==='waitingOfficeRequests')))return {status:'not_accessible'}
    if(!bound.supervisorRosterDigest||bound.supervisorRosterDigest!==before)return {status:'unavailable'}
    let state:ReturnType<typeof enrollmentStates>|undefined
    const stats=()=>state??=enrollmentStates(pairs,now)
    // Count only the requested official thesis status, with the
    // submission owner and admission programme both within the same pair.
    // A completed result is not interchangeable with a pending submission.
    const thesisCount=(statuses?:string[])=>pairs.length?db.thesisSubmission.count({where:{
      OR:pairs.map(({userId,programId})=>({userId,admission:{is:{userId,programId}}})),
      ...(statuses?{status:{in:statuses}}:{}),
    }}):Promise.resolve(0)
    const reads:Record<CampusSupervisorField,()=>Promise<number>>={
      currentStudents:async()=> (await stats()).currentStudents,
      currentEnrollments:async()=> (await stats()).currentEnrollments,
      graduatedEnrollments:async()=> (await stats()).graduatedEnrollments,
      expiredEnrollments:async()=> (await stats()).expiredEnrollments,
      pendingAssignments:()=>pairs.length?db.assignmentSubmission.count({where:{status:'SUBMITTED',OR:pairs.map(({userId,programId})=>({userId,assignment:{programId}}))}}):Promise.resolve(0),
      pendingUnitGradeReviews:()=>pairs.length?db.examAttempt.count({where:{appealStatus:'PENDING',OR:pairs.map(({userId,programId})=>({userId,exam:{unit:{programId}}}))}}):Promise.resolve(0),
      pendingFinalGradeReviews:()=>pairs.length?db.programExamAttempt.count({where:{appealStatus:'PENDING',OR:pairs.map(({userId,programId})=>({userId,exam:{programId}}))}}):Promise.resolve(0),
      pendingReopenAppeals:()=>pairs.length?db.reopenAppeal.count({where:{status:'PENDING',OR:pairs}}):Promise.resolve(0),
      pendingOfficeRequests:()=>db.campusOfficeLine.count({where:{host:user.id,OR:[{state:'waiting',expires:{gt:now}},{booking:'requested',appointment:{gt:now}}]}}),
      pendingAppointmentRequests:()=>db.campusOfficeLine.count({where:{host:user.id,booking:'requested',appointment:{gt:now}}}),
      waitingOfficeRequests:()=>db.campusOfficeLine.count({where:{host:user.id,state:'waiting',expires:{gt:now}}}),
      assignedTheses:()=>thesisCount(),
      submittedTheses:()=>thesisCount(['SUBMITTED']),scheduledTheses:()=>thesisCount(['SCHEDULED']),
      approvedTheses:()=>thesisCount(['RESULT_APPROVED']),revisionTheses:()=>thesisCount(['NEEDS_REVISION','PLAN_NEEDS_REVISION','FINAL_NEEDS_REVISION']),
      upcomingLectures:async()=> (await db.lectureSession.findMany({where:{...staffLectureScope(user),status:{in:['SCHEDULED','LIVE']},endsAt:{gt:now},...(bound.kind==='programme'?{series:{programId:bound.programId}}:{})},select:{series:{select:{programId:true}}}})).filter(row=>isLecturesEnabledForProgram(row.series.programId)).length,
      unpaidInvoices:()=>countAssignedUnpaidInvoices(pairs),
    }
    if(requested.some(key=>!Object.hasOwn(reads,key)))return {status:'unavailable'}
    const entries=await Promise.all([...new Set(requested)].map(async key=>[key,await reads[key]()] as const))
    const fresh=await getCurrentUser()
    if(!fresh||!campusBoundActorMatches(bound,fresh))return {status:'not_accessible'}
    if(campusSupervisorRosterDigest(await assignedPairs(fresh))!==before)return {status:'unavailable'}
    return {status:'ok',counts:Object.fromEntries(entries)}
  }catch{return {status:'unavailable'}}
}

/**
 * Official read-only supervision overview for the signed-in active supervisor.
 * Identity and assignment scope come solely from the authenticated session and
 * `supervisorAppealScope`. Returns no email, phone, user IDs, enrollment IDs,
 * thesis abstracts, private review notes, or grading feedback.
 */
export async function readCampusSupervisorFacts(programId?: string): Promise<CampusSupervisorRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) {
    return { status: 'not_accessible' }
  }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || user.role !== 'SUPERVISOR') {
      return { status: 'not_accessible' }
    }

    const now = new Date()
    const rawScope = await supervisorAppealScope(user)
    const allPairs = rawScope && 'OR' in rawScope && Array.isArray(rawScope.OR) ? rawScope.OR : []
    const pairs = programId ? allPairs.filter((pair) => pair.programId === programId) : allPairs
    if (programId && !pairs.length) {
      return { status: 'not_accessible' }
    }

    const [lectureRows, pendingOfficeRequests] = await Promise.all([
      db.lectureSession.findMany({
        where: {
          ...staffLectureScope(user),
          status: { in: ['SCHEDULED', 'LIVE'] },
          endsAt: { gt: now },
          ...(programId ? { series: { programId } } : {}),
        },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
                select: {
          title: true,
          startsAt: true,
          endsAt: true,
          status: true,
          series: { select: { programId: true } },
        },
      }),
      db.campusOfficeLine.count({
        where: {
          host: user.id,
          OR: [
            { state: 'waiting', expires: { gt: now } },
            { booking: 'requested', appointment: { gt: now } },
          ],
        },
      }),
    ])

    const enabledLectures = lectureRows.filter((row) => isLecturesEnabledForProgram(row.series.programId))
    const lectures: StaffLectureFact[] = enabledLectures.slice(0, LECTURE_LIMIT).map((row) => ({
      title: row.title,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      status: row.status === 'LIVE' ? 'LIVE' : 'SCHEDULED',
    }))

    if (!pairs.length) {
      return {
        status: 'ok',
        scope: programId ? 'program' : 'account',
        summary: {
          currentStudents: 0,
          currentEnrollments: 0,
          graduatedEnrollments: 0,
          expiredEnrollments: 0,
          pendingAssignments: 0,
          pendingUnitGradeReviews: 0,
          pendingFinalGradeReviews: 0,
          pendingReopenAppeals: 0,
          pendingOfficeRequests,
          assignedTheses: 0,
          upcomingLectures: enabledLectures.length,
        },
        students: [],
        theses: [],
        lectures,
        truncated: {
          students: false,
          theses: false,
          lectures: enabledLectures.length > LECTURE_LIMIT,
        },
      }
    }

    const [
      enrollments,
      pendingAssignments,
      pendingUnitGradeReviews,
      pendingFinalGradeReviews,
      pendingReopenAppeals,
      thesisRows,
      assignedTheses,
      allEnrollmentStates,
    ] = await Promise.all([
      db.enrollment.findMany({
        where: {
          OR: pairs,
          status: { in: [...OPEN_ENROLLMENT_STATUSES, 'EXPIRED'] },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: STUDENT_LIMIT + 1,
        select: {
          userId: true,
          programId: true,
          status: true,
          createdAt: true,
          academicStartedAt: true,
          renewedUntil: true,
          extensionDays: true,
          certificateNo: true,
          completedUnits: true,
          user: { select: { name: true } },
          program: { select: { titleAr: true, ...studyPeriodFields } },
        },
      }),
      db.assignmentSubmission.count({
        where: {
          status: 'SUBMITTED',
          OR: pairs.map(({ userId, programId: pid }) => ({ userId, assignment: { programId: pid } })),
        },
      }),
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
      db.reopenAppeal.count({
        where: { status: 'PENDING', OR: pairs },
      }),
      db.thesisSubmission.findMany({
        where: { admission: { is: { OR: pairs } } },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: THESIS_LIMIT + 1,
        select: {
          title: true,
          status: true,
          defenseDate: true,
          user: { select: { name: true } },
          admission: { select: { program: true } },
        },
      }),
      db.thesisSubmission.count({
        where: { admission: { is: { OR: pairs } } },
      }),
      enrollmentStates(pairs,now),
    ])

    const visibleEnrollments = enrollments.slice(0, STUDENT_LIMIT)
    const students: AssignedStudentFact[] = visibleEnrollments.map((row) => ({
      studentName: row.user.name,
      programTitle: row.program.titleAr,
      studyState: enrollmentArchiveMode(row, now) ?? 'CURRENT',
      completedUnitsCount: safeArrayLength(row.completedUnits),
    }))

    const theses: AssignedThesisFact[] = thesisRows.slice(0, THESIS_LIMIT).map((row) => ({
      studentName: row.user.name,
      programTitle: row.admission?.program ?? '',
      title: row.title,
      status: row.status,
      defenseDate: row.defenseDate ? row.defenseDate.toISOString() : null,
    }))

    return {
      status: 'ok',
      scope: programId ? 'program' : 'account',
      summary: {
        ...allEnrollmentStates,
        pendingAssignments,
        pendingUnitGradeReviews,
        pendingFinalGradeReviews,
        pendingReopenAppeals,
        pendingOfficeRequests,
        assignedTheses,
        upcomingLectures: enabledLectures.length,
      },
      students,
      theses,
      lectures,
      truncated: {
        students: enrollments.length > STUDENT_LIMIT,
        theses: thesisRows.length > THESIS_LIMIT,
        lectures: enabledLectures.length > LECTURE_LIMIT,
      },
    }
  } catch {
    return { status: 'unavailable' }
  }
}
