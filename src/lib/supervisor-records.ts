import { gradeReviewLines } from '@/components/campus/campus-academic'
import { asksExamRecord, asksGradeReview } from '@/lib/campus-intents'
import { readCampusContext } from '@/lib/campus-context'
import { NextRequest } from 'next/server'
import { answerCampusQuestion, type Question } from '@/lib/campus-talk'

// Both chat surfaces use the current session. Never include this result in model history.
export async function supervisorRecords(request:NextRequest, query:Question, previous?:string) {
  const context = await readCampusContext(query.programId, asksExamRecord(query.question), /واجب|تكليف/.test(query.question), query.question)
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
  const reply = answerCampusQuestion(query, context, previous)
  return {context,reply}
}
