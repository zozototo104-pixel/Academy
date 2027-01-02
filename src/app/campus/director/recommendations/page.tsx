import {notFound} from 'next/navigation'
import {directorCaseKindLabel} from '@/lib/campus-director-case-label'
import {getCurrentUser} from '@/lib/auth'
import {db} from '@/lib/db'
import {directorRecommendationConfig} from '@/lib/campus-director-recommendations'
import {readDirectorReviewerVisits} from '@/lib/campus-director-reviewer-visits'
import {DirectorReviewerVisits} from '@/components/campus/DirectorReviewerVisits'

export const dynamic='force-dynamic'
const time = new Intl.DateTimeFormat('ar',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Gaza'})
const labels:Record<string,string>={EXECUTED:'منفّذة بقرار رسمي',PENDING:'بانتظار القرار',APPROVED_NOT_EXECUTED:'معتمدة ولم تُنفّذ',REJECTED:'مرفوضة'}

export default async function DirectorRecommendationsIndex(){
  const config=directorRecommendationConfig(process.env)
  if(!config)notFound()
  const actor=await getCurrentUser()
  if(!actor||actor.role!=='ADMIN'||actor.status!=='ACTIVE'||![config.author,config.approver].includes(actor.id))notFound()
  const author=actor.id===config.author
  const scope=author?{authorId:actor.id}:{approverId:actor.id}
  const [rows,visits]=await Promise.all([
    db.campusDirectorRecommendation.findMany({where:scope,select:{id:true,status:true,caseType:true,bookingId:true,createdAt:true},
      orderBy:[{createdAt:'desc'},{id:'desc'}],take:50}),
    author?readDirectorReviewerVisits(actor.id,new Date()):[],
  ])
  return <main dir="rtl" className="mx-auto min-h-screen max-w-4xl space-y-5 bg-[#f6f3eb] p-5 text-slate-900">
    <a href="/admin" className="font-semibold underline">العودة إلى الإدارة</a>
    <header className="rounded-2xl bg-[#102824] p-6 text-white">
      <p>مكتب الدكتور محمد · معاينة خاصة</p><h1 className="text-3xl font-black">التوصيات</h1>
      <p>{author?'تسجيل توصية للمقابلة التي حضرها الطالب، حتى بعد انتهاء الموعد، ومتابعة نتيجتها.':'اعتماد التوصيات أو رفضها. الاعتماد لا ينفّذ القرار الرسمي.'}</p>
    </header>
    {author&&<DirectorReviewerVisits initial={visits}/>}
    <section className="space-y-3 rounded-2xl border bg-white p-5">
      <h2 className="text-xl font-bold">السجل</h2>
      {!rows.length&&<p>لا توصيات في نطاق حسابك.</p>}
      {rows.map(item=><article key={item.id} className="space-y-1 rounded-xl border p-4">
        <p>{directorCaseKindLabel(item.caseType)} · {time.format(item.createdAt)}</p>
        <p className="font-bold">{labels[item.status]??'حالة غير متاحة'}</p>
        {!author&&<a href={'/campus/director/recommendations/'+encodeURIComponent(item.id)} className="font-semibold underline">افتح التوصية</a>}
      </article>)}
    </section>
  </main>
}
