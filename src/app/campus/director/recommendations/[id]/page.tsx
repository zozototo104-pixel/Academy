import {DirectorBrief} from '@/components/campus/DirectorBrief'
import {directorBrief} from '@/lib/campus-director-brief'
import {notFound} from 'next/navigation'
import {directorCaseKindLabel} from '@/lib/campus-director-case-label'
import {getCurrentUser} from '@/lib/auth'
import {db} from '@/lib/db'
import {directorRecommendationConfig,directorRecommendationId} from '@/lib/campus-director-recommendations'
import {DirectorRecommendationDecision} from '@/components/campus/DirectorRecommendationDecision'
export const dynamic='force-dynamic'

export default async function DirectorRecommendationPage({params}:{params:Promise<{id:string}>}){
  const config=directorRecommendationConfig(process.env)
  if(!config)notFound()
  const actor=await getCurrentUser()
  if(!actor||actor.role!=='ADMIN'||actor.status!=='ACTIVE'||actor.id!==config.approver)notFound()
  const {id}=await params
  if(!directorRecommendationId.test(id))notFound()
  const row=await db.campusDirectorRecommendation.findFirst({
    where:{id,approverId:actor.id},select:{id:true,caseId:true,caseDecidedAt:true,bookingId:true,ownerId:true,caseType:true,programId:true,rationale:true,status:true,rejectionReason:true,executionRef:true},
  })
  if(!row)notFound()
  const [brief,visit]=await Promise.all([directorBrief(row),db.campusDirectorBooking.findFirst({
    where:{id:row.bookingId,ownerId:row.ownerId,caseId:row.caseId},select:{summary:true}})])
  const title=row.programId?await db.program.findUnique({where:{id:row.programId},select:{titleAr:true}}):null
  return <main dir="rtl" className="mx-auto min-h-screen max-w-3xl space-y-5 bg-[#f6f3eb] p-5 text-slate-900 sm:p-8">
    <nav aria-label="التوصيات"><a href="/campus/director/recommendations" className="font-semibold underline">كل توصياتي</a></nav>
    <header className="rounded-2xl bg-[#102824] p-5 text-white">
      <p>مكتب الدكتور محمد · معاينة خاصة</p><h1 className="mt-1 text-3xl font-black">التوصيات</h1>
    </header>
    <article className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="text-xl font-bold">توصية · {directorCaseKindLabel(row.caseType)}</h2>
      {!brief&&title&&<p>البرنامج: {title.titleAr}</p>}
      <DirectorBrief brief={brief}/>
      {visit&&<p className="whitespace-pre-wrap break-words">شرح صاحب القضية · {visit.summary}</p>}
      <p className="whitespace-pre-wrap break-words">التوصية وأسبابها · {row.rationale}</p>
      {row.rejectionReason&&<p>سبب الرفض · {row.rejectionReason}</p>}
      {row.executionRef&&<p className="break-all">مرجع التنفيذ · {row.executionRef}</p>}
      <DirectorRecommendationDecision id={row.id} caseType={row.caseType} initial={row.status}/>
    </article>
  </main>
}
