import {NextRequest,NextResponse} from 'next/server'
import {db} from '@/lib/db'
import {getCurrentUser} from '@/lib/auth'
import {campusRateLimitResponse} from '@/lib/campus-rate-limit'
import {pulse,leave,cutoff,digest,validTab} from '@/lib/campus-presence'
import {enrollmentArchiveMode,studyPeriodFields} from '@/lib/enrollment-status'
import {isVerifiedStudent} from '@/lib/student-record-ownership'
import {isStudyKind,encodeStudy,decodeStudy,canSeeStudyDetails,studyKindLabels,type StudyKind} from '@/lib/campus-study'
import {canReadStudyUnitSource,visibleStudyBooks} from '@/lib/learning-material-policy'

export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}
const result=(data:unknown,status=200)=>NextResponse.json(data,{headers,status})
const denied=()=>result({error:'هذه المساحة غير متاحة لحسابك.'},403)
const failed=()=>result({error:'تعذّر تحديث قاعة المذاكرة.'},503)
const STUDY_ROOM='study-hall'

const material={id:true,title:true,programId:true,status:true,semester:true} as const
const unitFields={...material,sourceBookId:true,cohortCurriculumVersionId:true} as const
async function resolveActivity(kind:StudyKind,activityId:string,userId:string){
  const where={id:activityId}
  const unit=kind==='unit'?await db.unit.findUnique({where,select:unitFields}):null
  const guide=kind==='reading'?await db.programStudyGuide.findUnique({where,select:{
    ...material,unitId:true,sections:true,sourceKnowledgeIds:true,
  }}):null
  const assignment=kind==='assignment'?await db.programAssignment.findUnique({where,select:{
    ...material,unitId:true,sourceKnowledgeIds:true,cohortCurriculumVersionId:true,
    submissions:{where:{userId},select:{status:true},take:1},
  }}):null
  if(unit&&unit.status!=='APPROVED'||guide&&guide.status!=='PUBLISHED'||assignment&&(
    assignment.status!=='PUBLISHED'||assignment.submissions.some(row=>row.status!=='NEEDS_REVISION')))return null
  const book=kind==='book'||(kind==='reading'&&!guide)?await db.book.findFirst({
    where:{id:activityId,AND:[visibleStudyBooks(userId)]},select:{title:true,programId:true},
  }):null
  const exam=kind==='exam'?await db.exam.findUnique({where,select:{title:true,status:true,unit:{select:unitFields}}}):null
  const final=kind==='exam'&&!exam?await db.programExam.findUnique({where,select:{...material,durationMin:true}}):null
  if(exam||final){
    if((exam||final)?.status!=='READY')return null
    const attemptWhere={userId,examId:activityId,status:'STARTED'}
    const orderBy={createdAt:'desc'} as const
    const started=exam?await db.examAttempt.findFirst({where:attemptWhere,orderBy,select:{createdAt:true}}):null
    const attempt=final?await db.programExamAttempt.findFirst({where:attemptWhere,orderBy,select:{startedAt:true,createdAt:true}}):null
    const start=started?.createdAt??attempt?.startedAt??attempt?.createdAt
    const minutes=final?final.durationMin+2:Math.max(1,Number(process.env.AACT_UNIT_EXAM_DURATION_MIN||60))
    if(!start||!Number.isFinite(minutes)||start.getTime()+minutes*60000<=Date.now())return null
  }
  const item=unit??guide??assignment??book??final??exam?.unit
  if(!item)return null
  const {programId}=item
  const enrollment=await db.enrollment.findUnique({
    where:{userId_programId:{userId,programId}},
    include:{program:{select:{titleAr:true,...studyPeriodFields,learningPlan:{select:{progressiveMaterialsEnabled:true}}}}},
  })
  if(!enrollment||enrollment.status!=='ACTIVE'||enrollmentArchiveMode(enrollment))return null
  const linkedId=assignment?.unitId??guide?.unitId
  const source=unit??exam?.unit??(linkedId?await db.unit.findUnique({where:{id:linkedId},select:unitFields}):null)
  if(linkedId&&!source||source&&(source.status!=='APPROVED'||source.programId!==programId))return null
  const versions=[assignment?.cohortCurriculumVersionId,source?.cohortCurriculumVersionId].filter(Boolean)
  if(versions.length){
    const {getCurrentCohortContentScope}=await import('@/lib/cohort-curriculum-scope')
    const scope=await getCurrentCohortContentScope(db,userId,programId)
    if(versions.some(id=>id!==scope.versionId))return null
  }
  const plan=enrollment.program.learningPlan
  if(source&&!await canReadStudyUnitSource(db,userId,source,plan))return null
  if(plan?.progressiveMaterialsEnabled&&(assignment||guide)){
    const policy=await import('@/lib/cohort-study-resource-visibility')
    if(assignment&&!(await policy.readableProgressiveAssignments(db,userId,[assignment])).has(activityId))return null
    if(guide&&!(await policy.readableProgressiveGuides(db,userId,[guide])).has(activityId))return null
  }
  const semester=Math.max(source?.semester||1,assignment?.semester||guide?.semester||final?.semester||1)
  if(semester>1){
    const {progressionGate}=await import('@/lib/progression')
    if(!(await progressionGate(db,{id:enrollment.id,userId,programId},semester,enrollment.program.category)).open)return null
  }
  return {title:exam?.title??item.title,programId,program:enrollment.program.titleAr,kind:book?'book' as const:kind}
}

// The platform pulse: a student studying a unit, assignment or exam on the
// platform appears in the study hall without opening the campus. Stale
// seats expire on read (35s presence cutoff), so closing the tab or going
// idle removes the figure automatically. Display only — never attendance.
export async function POST(req:NextRequest){
  try{
    const receivedAt=new Date()
    if(req.headers.get('sec-fetch-site')!=='same-origin'||!req.headers.get('content-type')?.startsWith('application/json'))return denied()
    const user=await getCurrentUser()
    if(!isVerifiedStudent(user))return denied()
    const limited=await campusRateLimitResponse(req,'study',headers,user!.id)
    if(limited)return limited
    const raw=await req.text()
    if(raw.length>900)return denied()
    const {tab,action,kind,activityId}=JSON.parse(raw)
    if(!validTab(tab))return denied()
    const actor=digest('study:'+user!.id)
    if(action==='leave'){await leave(actor,tab,STUDY_ROOM);return result({ok:true})}
    if(action!=='pulse'||!isStudyKind(kind)||typeof activityId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(activityId))return denied()
    const activity=await resolveActivity(kind,activityId,user!.id)
    if(!activity){
      await leave(actor,tab,STUDY_ROOM)
      return denied()
    }
    const previous=await db.campusPresence.findUnique({where:{actor},select:{social:true,room:true,updatedAt:true}})
    const before=previous?.room===STUDY_ROOM&&previous.updatedAt>=cutoff()?decodeStudy(previous.social):null
    const startedAt=before&&before.kind===activity.kind&&before.activityId===activityId?before.startedAt:Date.now()
    const social=encodeStudy({userId:user!.id,...activity,activityId,startedAt})
    if(!await pulse({receivedAt,actor,role:user!.role,room:STUDY_ROOM,place:'study-hall',signal:'',tab,seated:true,social}))
      return result({error:'قاعة المذاكرة ممتلئة الآن.'},409)
    return result({ok:true,studying:true})
  }catch{return failed()}
}

// The hall view. Admins see every seated student's name, program, current
// activity and start time; a supervisor sees only assigned students (same
// program); students see anonymous seats only — no name, program, activity
// kind/title or start time for anyone else. Visitors see nothing.
export async function GET(req:NextRequest){
  try{
    const user=await getCurrentUser()
    if(!user)return denied()
    if(user.role!=='ADMIN'&&user.role!=='SUPERVISOR'&&!isVerifiedStudent(user))return denied()
    if(user.role==='STUDENT'){
      // The hall is only for active students with a program. A graduate
      // (completed/certified, no active enrollment) is told so from their
      // own record and offered the graduation hall instead of entering.
      const enrollments=await db.enrollment.findMany({where:{userId:user.id},
        select:{status:true,certificateNo:true,renewedUntil:true,createdAt:true,extensionDays:true,
          program:{select:{titleAr:true,...studyPeriodFields}}}})
      const active=enrollments.some(e=>e.status==='ACTIVE'&&!enrollmentArchiveMode(e))
      if(!active){
        const graduated=enrollments.find(e=>e.status==='CERTIFIED'||e.status==='COMPLETED'||enrollmentArchiveMode(e)==='GRADUATED')
        if(graduated)return result({code:'GRADUATED',
          error:'أنت تخرجت وتم إنهاء برنامجك'+(graduated.program?.titleAr?' «'+graduated.program.titleAr+'»':'')+'، ولا يوجد نشاط لك لمتابعة قراءة الوحدات أو حل الامتحانات والواجبات.',
          action:{label:'الانتقال لقاعة الخريجين',href:'/campus/graduation'}},403)
        return result({code:'NO_ACTIVE_PROGRAM',error:'قاعة المذاكرة مفتوحة للطلاب النشطين الذين لديهم برنامج فقط.'},403)
      }
    }
    const limited=await campusRateLimitResponse(req,'study',headers,user.id)
    if(limited)return limited
    const rows=await db.campusPresence.findMany({where:{room:STUDY_ROOM,updatedAt:{gte:cutoff()}},orderBy:{seat:'asc'},
      select:{seat:true,social:true,tab:true}})
    const seated=rows.flatMap(r=>{
      const activity=decodeStudy(r.social)
      if(!activity||!r.seat)return []
      const visit=digest(JSON.stringify([user.id,r.tab,r.seat,activity.userId,activity.startedAt,activity.activityId]))
      return [{seat:r.seat,activity,visit}]
    })
    const assigned=new Set<string>()
    if(user.role==='SUPERVISOR'&&seated.length){
      // Consider all current assignments for each pair, including replacements
      // and AI assignments. Never infer current ownership from an old link.
      const links=await db.admissionApplication.findMany({
        where:{userId:{in:[...new Set(seated.map(r=>r.activity.userId))]},
          programId:{in:[...new Set(seated.map(r=>r.activity.programId))]},
          user:{status:'ACTIVE'}},
        orderBy:[{createdAt:'desc'},{id:'desc'}],
        select:{userId:true,programId:true,supervisorId:true,supervisionMode:true,status:true},
      })
      const seen=new Set<string>()
      for(const link of links){
        const key=link.userId+':'+link.programId
        const current=['SUPERVISOR_ASSIGNED','THESIS','SCHEDULED','RESULT_APPROVED'].includes(link.status)
        if(seen.has(key)){if(current)assigned.delete(key);continue}
        seen.add(key)
        if(!current)continue
        if(link.supervisorId===user.id&&['HUMAN','HYBRID'].includes(link.supervisionMode))assigned.add(key)
      }
    }
    const detailedIds=[...new Set(seated.filter(r=>canSeeStudyDetails(user,r.activity!.userId,r.activity!.programId,assigned)).map(r=>r.activity!.userId))]
    const names=new Map<string,string>()
    if(detailedIds.length){
      const users=await db.user.findMany({where:{id:{in:detailedIds}},select:{id:true,name:true}})
      for(const u of users)names.set(u.id,u.name)
    }
    // Activity-kind totals are admin board data; they would tell a student
    // what peers are doing, so only admins receive them.
    const groups:Record<string,number>={}
    if(user.role==='ADMIN')for(const r of seated)groups[r.activity!.kind]=(groups[r.activity!.kind]||0)+1
    return result({
      total:seated.length,
      groups:Object.entries(groups).map(([kind,count])=>({kind,label:studyKindLabels[kind as StudyKind],count})),
      people:seated.map(r=>{
        const a=r.activity!
        const mine=a.userId===user.id
        if(!canSeeStudyDetails(user,a.userId,a.programId,assigned))return {seat:r.seat,mine}
        return {visit:r.visit,seat:r.seat,mine,kind:a.kind,label:studyKindLabels[a.kind],name:names.get(a.userId)||'طالب',
          program:a.program,title:a.title,startedAt:a.startedAt}
      }),
    })
  }catch{return failed()}
}
