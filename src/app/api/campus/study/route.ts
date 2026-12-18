import {NextRequest,NextResponse} from 'next/server'
import {db} from '@/lib/db'
import {getCurrentUser} from '@/lib/auth'
import {campusRateLimitResponse} from '@/lib/campus-rate-limit'
import {pulse,leave,cutoff,digest,validTab} from '@/lib/campus-presence'
import {isVerifiedStudent} from '@/lib/student-record-ownership'
import {classifyActivity,programIdFromPath,sanitizeTitle,encodeStudy,decodeStudy,canSeeStudyDetails,studyKindLabels} from '@/lib/campus-study'

export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}
const result=(data:unknown,status=200)=>NextResponse.json(data,{headers,status})
const denied=()=>result({error:'هذه المساحة غير متاحة لحسابك.'},403)
const failed=()=>result({error:'تعذّر تحديث قاعة المذاكرة.'},503)
export const STUDY_ROOM='study-hall'

// The platform pulse: sent by StudyPulse from ordinary platform pages, so a
// student solving units/assignments/exams appears in the study hall without
// opening the campus. Stale rows expire on read (35s cutoff), so closing the
// tab or going idle removes the figure automatically.
export async function POST(req:NextRequest){
  try{
    if(req.headers.get('sec-fetch-site')!=='same-origin'||!req.headers.get('content-type')?.startsWith('application/json'))return denied()
    const user=await getCurrentUser()
    const limited=await campusRateLimitResponse(req,'study',headers,user?.id)
    if(limited)return limited
    if(!user||!isVerifiedStudent(user))return denied()
    const raw=await req.text()
    if(raw.length>900)return denied()
    const {tab,action,pathname,search,title}=JSON.parse(raw)
    if(!validTab(tab))return denied()
    const actor=digest('study:'+user.id)
    if(action==='leave'){await leave(actor,tab,STUDY_ROOM);return result({ok:true})}
    if(action!=='pulse'||typeof pathname!=='string'||pathname.length>200)return denied()
    const kind=classifyActivity(pathname,typeof search==='string'?search.slice(0,200):'')
    if(!kind){await leave(actor,tab,STUDY_ROOM);return result({ok:true,studying:false})}
    const programId=programIdFromPath(pathname)
    let program:string|null=null
    if(programId){
      const enrollment=await db.enrollment.findUnique({where:{userId_programId:{userId:user.id,programId}},select:{program:{select:{titleAr:true}}}})
      if(!enrollment)return denied()
      program=enrollment.program.titleAr
    }
    const previous=await db.campusPresence.findUnique({where:{actor},select:{social:true,room:true}})
    const before=previous?.room===STUDY_ROOM?decodeStudy(previous.social):null
    const cleanTitle=sanitizeTitle(title)
    const startedAt=before&&before.kind===kind&&before.title===cleanTitle?before.startedAt:Date.now()
    const social=encodeStudy({userId:user.id,kind,title:cleanTitle,programId,program,startedAt})
    if(!await pulse({actor,role:user.role,room:STUDY_ROOM,place:'study-hall',signal:'',tab,seated:true,social}))
      return result({error:'قاعة المذاكرة ممتلئة الآن.'},409)
    return result({ok:true,studying:true})
  }catch{return failed()}
}

// The hall view. Admins see every seated student's name, program, current
// activity and start time; a supervisor sees only assigned students; students
// see anonymous seated figures grouped by activity kind, never details.
export async function GET(req:NextRequest){
  try{
    const user=await getCurrentUser()
    if(!user)return denied()
    const limited=await campusRateLimitResponse(req,'study',headers,user.id)
    if(limited)return limited
    if(user.role!=='ADMIN'&&user.role!=='SUPERVISOR'&&!isVerifiedStudent(user))return denied()
    const rows=await db.campusPresence.findMany({where:{room:STUDY_ROOM,updatedAt:{gte:cutoff()}},orderBy:{seat:'asc'},
      select:{actor:true,seat:true,social:true}})
    const seated=rows.map(r=>({seat:r.seat,activity:decodeStudy(r.social)})).filter(r=>r.activity)
    let assigned=new Set<string>()
    if(user.role==='SUPERVISOR'){
      const links=await db.admissionApplication.findMany({where:{supervisorId:user.id},select:{userId:true}})
      assigned=new Set(links.map(l=>l.userId))
    }
    const detailedIds=[...new Set(seated.filter(r=>canSeeStudyDetails(user,r.activity!.userId,assigned)).map(r=>r.activity!.userId))]
    const names=new Map<string,string>()
    if(detailedIds.length){
      const users=await db.user.findMany({where:{id:{in:detailedIds}},select:{id:true,name:true}})
      for(const u of users)names.set(u.id,u.name)
    }
    const groups:Record<string,number>={}
    for(const r of seated)groups[r.activity!.kind]=(groups[r.activity!.kind]||0)+1
    return result({
      total:seated.length,
      groups:Object.entries(groups).map(([kind,count])=>({kind,label:studyKindLabels[kind as keyof typeof studyKindLabels],count})),
      people:seated.map(r=>{
        const a=r.activity!
        const mine=a.userId===user.id
        if(!canSeeStudyDetails(user,a.userId,assigned))return {seat:r.seat,mine,kind:a.kind}
        return {seat:r.seat,mine,kind:a.kind,label:studyKindLabels[a.kind],name:names.get(a.userId)||'طالب',
          program:a.program,title:a.title,startedAt:a.startedAt}
      }),
    })
  }catch{return failed()}
}
