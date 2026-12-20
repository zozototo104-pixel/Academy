import {notFound} from 'next/navigation'
import {getCurrentUser} from '@/lib/auth'
import {db} from '@/lib/db'
import {canFileDirectorRecommendation,directorRecommendationConfig,directorRecommendationFollowupMs} from '@/lib/campus-director-recommendations'
import {DirectorInterviewChat} from '@/components/campus/DirectorInterviewChat'
import {DirectorRecommendationAuthor} from '@/components/campus/DirectorRecommendationAuthor'

export const dynamic='force-dynamic'
const time = new Intl.DateTimeFormat('ar',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Gaza'})
const labels:Record<string,string>={PENDING:'بانتظار القرار',APPROVED_NOT_EXECUTED:'معتمدة ولم تُنفّذ',REJECTED:'مرفوضة'}

export default async function DirectorRecommendationsIndex(){
  const config=directorRecommendationConfig(process.env)
  if(!config)notFound()
  const actor=await getCurrentUser()
  if(!actor||actor.role!=='ADMIN'||actor.status!=='ACTIVE'||![config.author,config.approver].includes(actor.id))notFound()
  const author=actor.id===config.author
  const now=new Date()
  const cutoff=new Date(now.getTime()-directorRecommendationFollowupMs)
  const scope=author?{authorId:actor.id}:{approverId:actor.id}
  const [rows,active]=await Promise.all([
    db.campusDirectorRecommendation.findMany({where:scope,select:{id:true,status:true,caseType:true,bookingId:true,createdAt:true},
      orderBy:[{createdAt:'desc'},{id:'desc'}],take:50}),
    author?db.campusDirectorBooking.findMany({
      where:{enteredAt:{not:null},startsAt:{lte:now},endsAt:{gt:cutoff},OR:[
        {state:'IN_SESSION',closedAt:null},{state:'ENDED',closedAt:{gt:cutoff}},
      ]},
      select:{id:true,caseType:true,summary:true,startsAt:true,endsAt:true,enteredAt:true,closedAt:true,state:true},
      orderBy:[{startsAt:'desc'},{id:'desc'}],take:50,
    }):[],
  ])
  const filed=active.length?await db.campusDirectorRecommendation.findMany({
    where:{authorId:actor.id,bookingId:{in:active.map(visit=>visit.id)}},select:{bookingId:true},
  }):[]
  const seen=new Set(filed.map(item=>item.bookingId))
  const awaiting=active.filter(visit=>canFileDirectorRecommendation(visit,now)&&(!seen.has(visit.id)||(visit.state==='IN_SESSION'&&visit.endsAt>now)))
  return <main dir="rtl" className="mx-auto min-h-screen max-w-4xl space-y-5 bg-[#f6f3eb] p-5 text-slate-900">
    <a href="/admin" className="font-semibold underline">العودة إلى الإدارة</a>
    <header className="rounded-2xl bg-[#102824] p-6 text-white">
      <p>مكتب الدكتور محمد · معاينة خاصة</p><h1 className="text-3xl font-black">التوصيات</h1>
      <p>{author?'تسجيل توصية للمقابلة التي حضرها الطالب، حتى بعد انتهاء الموعد، ومتابعة نتيجتها.':'اعتماد التوصيات أو رفضها. الاعتماد لا ينفّذ القرار الرسمي.'}</p>
    </header>
    {author&&<section className="space-y-4 rounded-2xl border bg-white p-5">
      <h2 className="text-xl font-bold">المقابلات المؤهلة لكتابة التوصية</h2>
      {!awaiting.length&&<p>لا مقابلة مؤهلة بحاجة إلى توصية جديدة.</p>}
      {awaiting.map(visit=><article key={visit.id} className="space-y-2 rounded-xl border p-4">
        <p className="font-bold">بدأت في {time.format(visit.startsAt)} بتوقيت غزة</p>
        <p className="whitespace-pre-wrap break-words">{visit.summary}</p>
        {visit.state==='IN_SESSION'&&visit.endsAt>now&&<DirectorInterviewChat key={visit.id} bookingId={visit.id}/>}
        {!seen.has(visit.id)&&<DirectorRecommendationAuthor bookingId={visit.id}/>}
      </article>)}
    </section>}
    <section className="space-y-3 rounded-2xl border bg-white p-5">
      <h2 className="text-xl font-bold">السجل</h2>
      {!rows.length&&<p>لا توصيات في نطاق حسابك.</p>}
      {rows.map(item=><article key={item.id} className="space-y-1 rounded-xl border p-4">
        <p>{item.caseType==='INSTALLMENT_REJECTED'?'مراجعة رفض التقسيط':'مراجعة رفض إعادة الفتح'} · {time.format(item.createdAt)}</p>
        <p className="font-bold">{labels[item.status]??'حالة غير متاحة'}</p>
        {!author&&<a href={'/campus/director/recommendations/'+encodeURIComponent(item.id)} className="font-semibold underline">افتح التوصية</a>}
      </article>)}
    </section>
  </main>
}
