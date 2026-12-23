import {campusRequestParts,campusRequestPlan} from './campus-request-plan'
import {campusAccountInquiry} from './campus-account-inquiry'
import {readCampusAccountContext} from './campus-account-status'
import { normalizeExamWording } from './supervisor-record-question'
import { gradeReviewLines } from '@/components/campus/campus-academic'
import { asksExamRecord, asksGradeReview } from '@/lib/campus-intents'
import { readCampusContext } from '@/lib/campus-context'
import type {CampusReadBinding} from '@/lib/campus-read-binding'
import { NextRequest } from 'next/server'
import { answerCampusQuestion, type Question } from '@/lib/campus-talk'

// Both chat surfaces use the current session. Never include this result in model history.
export async function supervisorRecords(request:NextRequest, query:Question, previous?:string, onReadBinding?: (binding:CampusReadBinding)=>void) {
  const question=normalizeExamWording(query.question)
  const attemptsFollowUp=query.desk==='exams-appeals' && previous && previous.length<=500 &&
    /محاول|امتحان|اختبار/.test(previous) && !/فاتور|منح|تقسيط|وحدات|واجب|برنامج/.test(previous) &&
    /^(?:طيب\s+)?كم (?:بقي|تبقى|تبقي|باقي|ضايل) لي[؟?!. ]*$/.test(question)
  query={...query,question:attemptsFollowUp?'كم محاولة بقيت لي؟':question}
  // Account/own-cohort questions do not require a finance or certificate
  // dashboard to load, including a compound request with an independently
  // bound invoice/application part. Other established service routes retain
  // their original context until their minimal planner binding is ready.
  const parts=campusRequestParts(query.question)
  const plans=parts.map(p=>({identity:campusAccountInquiry(p),plan:campusRequestPlan(p)}))
  if(onReadBinding&&plans.some(p=>p.identity||p.plan.clauses.some(c=>c.operation==='cohort-launch'))&&
      plans.every(p=>p.identity||p.plan.clauses.length>0&&p.plan.clauses.every(c=>['cohort-launch','invoice','installments','status','excluded'].includes(c.operation)&&
        ['admissions','finance'].includes(c.topic)||c.operation==='excluded'))){
    const {context,binding}=await readCampusAccountContext()
    onReadBinding(binding)
    return {context,reply:{desk:query.desk,intent:'unknown' as const,answer:'',actions:[]},minimalBinding:true}
  }
  const context = await readCampusContext(query.programId, asksExamRecord(query.question), /واجب|تكليف/.test(query.question), query.question, false, undefined, undefined,onReadBinding)
  if (context.role==='STUDENT' && asksGradeReview(query.question)) {
    const selected = query.programId ? context.programs.find(p=>p.id===query.programId)
      : context.programs.length===1 ? context.programs[0] : undefined
    if (selected?.state==='active' && !selected.applicantOnly) {
      // Invoke the official read handler in this request's session. No outbound fetch.
      const { GET } = await import('@/app/api/program-exam/appeal/route')
      const url = new URL('/api/program-exam/appeal', request.url)
      url.searchParams.set('programId',selected.id)
      const response = await GET(new NextRequest(url))
      const result = response.ok ? await response.json() : undefined
      const lines = gradeReviewLines(Array.isArray(result?.attempts) ? result.attempts : undefined)
      context.cards.push({ programId:selected.id, desk:'exams-appeals', title:selected.title,
        label:'مراجعة درجات الامتحانات', href:'/dashboard/program/'+encodeURIComponent(selected.id)+'?section=appeals',
        detail:lines.length ? lines.join('\n') : 'لم تظهر نتيجة امتحان قابلة للعرض في هذا البرنامج. راجع النتائج بعد تسليم الامتحان أو اطلب مساعدة المكتب.' })
    }
  }
  if (context.role==='STUDENT' && /رسالتي|رسالة التخرج|رساله التخرج|بحث التخرج|مناقش|الرسالة|الرساله/.test(query.question)) {
    const program=query.programId ? context.programs.find(p=>p.id===query.programId)
      : context.programs.length===1 ? context.programs[0] : undefined
    if(program?.state==='active' && !program.applicantOnly && program.researchRequired===true) {
      const {campusThesis}=await import('@/lib/campus-thesis')
      const {getCurrentUser}=await import('@/lib/auth')
      const actor=await getCurrentUser()
      if(actor) {
        const result=await campusThesis(actor.id,program.id,context)
        const existing=context.cards.find(c=>c.label==='بحث التخرج' && c.programId===program.id)
        if(existing) existing.detail=result.detail
        else context.cards.push({desk:'research',programId:program.id,title:program.title,detail:result.detail,
          label:'بحث التخرج',href:'/dashboard/program/'+encodeURIComponent(program.id)+'?tab=thesis'})
      }
    }
  }
  const reply = answerCampusQuestion(query, context, previous)
  if (reply?.intent==='researcher' && context.role==='STUDENT') {
    const { GET } = await import('@/app/api/my/academic-research/route')
    const portal=await GET()
    if (portal.ok) {
      const {profile,applications,program}=await portal.json()
      const {applicationLabels}=await import('@/lib/campus-context')
      reply.answer=[
        profile ? (profile.isAccreditationActive ? 'اعتماد الباحث ساري.' : 'اعتماد الباحث غير ساري.')+
          ' عدد الأبحاث في سجلك '+profile.submissions.length+'.' : 'لا يظهر ملف باحث في حسابك.',
        ...applications.map((app:{reference:string;status:string})=>'طلب '+app.reference+' · '+(applicationLabels[app.status] ?? app.status)),
        !profile && !applications.length ? (program.intakeOpen ? 'التقديم مفتوح من بوابة الباحث.' : 'التقديم مغلق حاليًا.') : '',
        'افتح بوابة الباحث لمتابعة النشر والتحكيم.'
      ].filter(Boolean).join('\n')
    }
  }
  return {context,reply}
}
