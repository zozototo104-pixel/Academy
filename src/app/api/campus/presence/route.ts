import {campusMembership,meetingAllowed} from '@/lib/campus-membership'
import {NextRequest,NextResponse} from 'next/server'
import {db} from '@/lib/db'
import {getCurrentUser} from '@/lib/auth'
import {campusRateLimitResponse} from '@/lib/campus-rate-limit'
import {pulse,leave,occupants,validTab,cutoff,digest} from '@/lib/campus-presence'
import {enrollmentArchiveMode,OPEN_ENROLLMENT_STATUSES,studyPeriodFields} from '@/lib/enrollment-status'
import {isVerifiedStudent} from '@/lib/student-record-ownership'

export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}
const result=(data:unknown,status=200)=>NextResponse.json(data,{headers,status})
const denied=(error='هذه المساحة غير متاحة لحسابك.')=>result({error},403)
const failed=()=>result({error:'تعذّر تحديث الحضور.'},503)
const spaces=['practice','research-centre','meetings','graduation','career','international','alumni','lounge','library']
const places=[...spaces,'lecture-hall','study-hall','ground','first','second','directory']
const assigned=['SUPERVISOR_ASSIGNED','THESIS','SCHEDULED','RESULT_APPROVED']
const signals=['','wave','help','ready','applause']
export async function GET(req:NextRequest){
  try{
    const user=await getCurrentUser()
    if(!user)return denied()
    const limited=await campusRateLimitResponse(req,'presence',headers,user.id)
    if(limited)return limited
    if(req.nextUrl.searchParams.has('meetings')){
      if(user.role!=='SUPERVISOR'&&!isVerifiedStudent(user))return denied()
      const rows=await db.admissionApplication.findMany({
        where:{...(user.role==='SUPERVISOR'?{supervisorId:user.id}:{userId:user.id}),user:{status:'ACTIVE'},supervisor:{status:'ACTIVE'},
          status:{in:assigned},supervisionMode:{in:['HUMAN','HYBRID']}},
        select:{id:true,userId:true,programId:true,supervisorId:true,program:true,user:{select:{name:true}},supervisor:{select:{name:true}}}
      })
      const allowed=await Promise.all(rows.map(meetingAllowed))
      return result({choices:rows.filter((_,i)=>allowed[i]).map(r=>({id:r.id,title:r.program+' · '+(user.role==='SUPERVISOR'?r.user?.name:r.supervisor?.name)}))})
    }
    if(user.role!=='ADMIN')return denied()
    const rows=await db.campusPresence.findMany({where:{updatedAt:{gte:cutoff()}},select:{room:true,role:true,signal:true,place:true,seat:true,zoom:true}})
    const visits=rows.filter(r=>r.room==='visit')
    const ids=[...new Set(rows.filter(r=>r.room.startsWith('lecture:')).map(r=>r.room.split(':')[1]))]
    const sessions=await db.lectureSession.findMany({where:{OR:[{id:{in:ids}},{status:{in:['LIVE','SCHEDULED']},startsAt:{lte:new Date()},endsAt:{gt:new Date()}}]},select:{id:true,title:true,startsAt:true,endsAt:true},take:100})
    const count=(place:string)=>visits.filter(r=>r.place===place).length
    return result({
      studying:rows.filter(r=>r.room==='study-hall').length,
      users:visits.length,guests:visits.filter(r=>r.role==='GUEST').length,students:visits.filter(r=>r.role==='STUDENT').length,
      staff:visits.filter(r=>['SUPERVISOR','ADMIN'].includes(r.role)).length,
      floors:[count('ground'),count('first')+count('library'),visits.filter(r=>!['ground','first','library','directory'].includes(r.place)).length],
      places:places.map(place=>({place,count:count(place),help:rows.filter(r=>r.place===place&&r.signal==='help').length,
        problems:visits.filter(r=>r.place===place&&r.signal==='offline').length})),
      sessions:sessions.map(s=>{
        const active=rows.filter(r=>r.room.startsWith('lecture:'+s.id+':'))
        return {title:s.title,id:s.id,students:active.filter(r=>r.role==='STUDENT').length,managers:active.filter(r=>r.role!=='STUDENT').length,
          hands:active.filter(r=>r.signal==='hand').length,zoom:active.filter(r=>r.zoom).length}
      })
    })
  }catch{return failed()}
}
export async function POST(req:NextRequest){
  const receivedAt=new Date()
  try{
    if(req.headers.get('sec-fetch-site')!=='same-origin'||!req.headers.get('content-type')?.startsWith('application/json'))return denied()
    const user=await getCurrentUser()
    const limited=await campusRateLimitResponse(req,'presence',headers,user?.id)
    if(limited)return limited
    const raw=await req.text()
    if(raw.length>900)return denied()
    const {tab,place,action,signal,scope,seat}=JSON.parse(raw)
    if(!validTab(tab)||!places.includes(place))return denied()
    const role=user?.role||'GUEST'
    if(action==='visit'||action==='exit'){
      const actor=digest(user?'visit:'+user.id:'guest:'+tab)
      if(action==='exit')await leave(actor,tab,'visit')
      else await pulse({actor,role,room:'visit',place,signal:signal==='offline'?signal:'',tab,seated:false})
      return result({ok:true})
    }
    if(!user||!spaces.includes(place)||!signals.includes(signal)||typeof scope!=='string'||scope.length>150)return denied()
    const actor=digest('space:'+user.id)
    const room=place+':'+digest(scope)
    if(action==='leave'){await leave(actor,tab,room);return result({ok:true})}
    if(action!=='pulse')return denied()
    if(place==='meetings'){
      if(role!=='SUPERVISOR'&&!isVerifiedStudent(user))return denied('لقاءات الإشراف للطالب المؤكد بريده ومشرفه المعيّن فقط. أكّد بريدك أو راجع مكتب الإشراف.')
      const link=await db.admissionApplication.findFirst({where:{id:scope,...(role==='SUPERVISOR'?{supervisorId:user.id}:{userId:user.id}),
        user:{status:'ACTIVE'},supervisor:{status:'ACTIVE'},status:{in:assigned},supervisionMode:{in:['HUMAN','HYBRID'] }},select:{userId:true,programId:true,supervisorId:true}})
      if(!link||!await meetingAllowed(link))return denied('لا لقاء إشرافيًا مؤكدًا لهذا الاختيار في حسابك. اختر لقاءك من قائمة لقاءاتي مع المشرف.')
    }else if(role==='ADMIN'||role==='SUPERVISOR'){
      // Staff monitor the halls the door promises them; no seat is taken.
    }else{
      if(!isVerifiedStudent(user))return denied('هذه القاعة للطلاب المؤكد بريدهم. أكّد بريد حسابك ثم أعد المحاولة.')
      if(['library','lounge','international','career'].includes(place)){
        if(scope!=='commons')return denied()
        if(place!=='library'){
          const membership=await campusMembership(user.id)
          if(!membership.current.length&&!membership.graduates.length&&!membership.waiting.length)return denied('هذه المساحة لمن له تسجيل قائم أو انتظار دفعة أو تخرّج. راجع حالة طلب التحاقك من مكتب القبول.')
        }
      }else{
        const e=await db.enrollment.findUnique({where:{userId_programId:{userId:user.id,programId:scope}},include:{program:{select:studyPeriodFields}}})
        if(!e)return denied('لا تسجيل لك في هذا البرنامج. اختر برنامجك المسجل أو راجع مكتب القبول.')
        if(!(OPEN_ENROLLMENT_STATUSES as readonly string[]).includes(e.status))return denied(e.status==='PENDING_PAYMENT'
          ? 'تسجيلك بانتظار استكمال السداد والقبول. راجع فاتورتك من مكتب المالية.'
          : e.status==='EXPIRED' ? 'انتهت مدة دراستك في هذا البرنامج. راجع خيارات التجديد من مكتب الامتحانات.'
          : 'حالة تسجيلك الحالية لا تفتح هذه القاعة. راجع حالة برنامجك أو تواصل مع الإدارة.')
        const archive=enrollmentArchiveMode(e)
        const completed=archive==='GRADUATED'
        if(['alumni','graduation'].includes(place)?!completed:!(place==='research-centre'&&completed)&&archive!==null)
          return denied(completed ? 'أنت تخرجت وتم إنهاء برنامجك، فهذه القاعة للطلاب الجاريين. وجهتك قاعة الخريجين.'
            : archive==='EXPIRED' ? 'انتهت مدة دراستك في هذا البرنامج. راجع خيارات التجديد من مكتب الامتحانات.'
            : 'هاي للخريجين وانت لم ينتهِ برنامجك بعد. أكمل متطلبات برنامجك أولًا.')
      }
    }
    if(!await pulse({receivedAt,actor,role,room,place,signal,seat,tab,seated:role==='STUDENT'}))return result({error:'المقعد مشغول.'},409)
    return result({people:await occupants(room,actor)})
  }catch{return failed()}
}
