import {NextRequest,NextResponse} from 'next/server'
import {db} from '@/lib/db'
import {getCurrentUser} from '@/lib/auth'
import {campusRateLimitResponse} from '@/lib/campus-rate-limit'
import {pulse,leave,cutoff,digest,validTab} from '@/lib/campus-presence'
import {enrollmentArchiveMode,studyPeriodFields} from '@/lib/enrollment-status'
import {isVerifiedStudent} from '@/lib/student-record-ownership'
import {isStudyKind,encodeStudy,decodeStudy,canSeeStudyDetails,studyKindLabels,type StudyKind} from '@/lib/campus-study'
import {visibleStudyBooks} from '@/lib/learning-material-policy'

export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}
const result=(data:unknown,status=200)=>NextResponse.json(data,{headers,status})
const denied=()=>result({error:'هذه المساحة غير متاحة لحسابك.'},403)
const failed=()=>result({error:'تعذّر تحديث قاعة المذاكرة.'},503)
export const STUDY_ROOM='study-hall'

// The client only names the activity kind and id (sent by StudyPulse from
// the unit / assignment / exam pages). Title and program are resolved here
// from records, so a client cannot claim another activity or program.
async function resolveActivity(kind:StudyKind,activityId:string,userId:string){
  if(kind==='unit'){
    const unit=await db.unit.findUnique({where:{id:activityId},select:{title:true,programId:true,status:true}})
    return unit?.status==='APPROVED'?{title:unit.title,programId:unit.programId}:null
  }
  if(kind==='assignment'){
    const assignment=await db.programAssignment.findUnique({where:{id:activityId},select:{title:true,programId:true,status:true}})
    return assignment?.status==='PUBLISHED'?{title:assignment.title,programId:assignment.programId}:null
  }
  if(kind==='reading'){
    const guide=await db.programStudyGuide.findUnique({where:{id:activityId},select:{title:true,programId:true,status:true}})
    if(guide)return guide.status==='PUBLISHED'?{title:guide.title,programId:guide.programId}:null
    // Books have no publish flag: only a book this student may actually
    // read (canonical visibleStudyBooks predicate) may name an activity,
    // so an unreleased/draft book title never reaches the hall.
    const book=await db.book.findFirst({where:{id:activityId,AND:[visibleStudyBooks(userId)]},select:{title:true,programId:true}})
    return book?{title:book.title,programId:book.programId}:null
  }
  const unitExam=await db.exam.findUnique({where:{id:activityId},select:{title:true,status:true,unit:{select:{programId:true}}}})
  if(unitExam)return unitExam.status==='READY'?{title:unitExam.title,programId:unitExam.unit.programId}:null
  const programExam=await db.programExam.findUnique({where:{id:activityId},select:{title:true,programId:true,status:true}})
  return programExam?.status==='READY'?{title:programExam.title,programId:programExam.programId}:null
}

// The platform pulse: a student studying a unit, assignment or exam on the
// platform appears in the study hall without opening the campus. Stale
// seats expire on read (35s presence cutoff), so closing the tab or going
// idle removes the figure automatically. Display only — never attendance.
export async function POST(req:NextRequest){
  try{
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
    if(!activity)return denied()
    const enrollment=await db.enrollment.findUnique({
      where:{userId_programId:{userId:user!.id,programId:activity.programId}},
      include:{program:{select:{titleAr:true,...studyPeriodFields}}}})
    if(!enrollment||enrollment.status!=='ACTIVE'||enrollmentArchiveMode(enrollment))return denied()
    const previous=await db.campusPresence.findUnique({where:{actor},select:{social:true,room:true,updatedAt:true}})
    const before=previous?.room===STUDY_ROOM&&previous.updatedAt>=cutoff()?decodeStudy(previous.social):null
    const startedAt=before&&before.kind===kind&&before.activityId===activityId?before.startedAt:Date.now()
    const social=encodeStudy({userId:user!.id,kind,activityId,title:activity.title.slice(0,300),
      programId:activity.programId,program:enrollment.program.titleAr,startedAt})
    if(!await pulse({actor,role:user!.role,room:STUDY_ROOM,place:'study-hall',signal:'',tab,seated:true,social}))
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
    const limited=await campusRateLimitResponse(req,'study',headers,user.id)
    if(limited)return limited
    const rows=await db.campusPresence.findMany({where:{room:STUDY_ROOM,updatedAt:{gte:cutoff()}},orderBy:{seat:'asc'},
      select:{seat:true,social:true}})
    const seated=rows.map(r=>({seat:r.seat,activity:decodeStudy(r.social)})).filter(r=>r.activity)
    let assigned=new Set<string>()
    if(user.role==='SUPERVISOR'){
      const links=await db.admissionApplication.findMany({where:{supervisorId:user.id,userId:{not:null},programId:{not:null}},
        select:{userId:true,programId:true}})
      assigned=new Set(links.map(l=>`${l.userId}:${l.programId}`))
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
        return {seat:r.seat,mine,kind:a.kind,label:studyKindLabels[a.kind],name:names.get(a.userId)||'طالب',
          program:a.program,title:a.title,startedAt:a.startedAt}
      }),
    })
  }catch{return failed()}
}
