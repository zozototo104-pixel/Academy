import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { getVerifiedStudentCampusSession } from '@/lib/auth'
import { readCampusExamFacts } from '@/lib/campus-context'
import { enrollmentBoundExamConversation,resolveCampusExamTargets } from '@/lib/campus-exam-conversation'
import { loadCampusExamReference } from '@/lib/campus-exam-reference-store'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import { db } from '@/lib/db'

export const dynamic = 'force-dynamic'

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/)
const requestBody = z.object({
  conversationId: key, programId: key, desk: key,
  examReference: z.string().uuid(), ordinal: z.number().int().min(1).max(20),
}).strict()
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }
const failure = (status: number, code: string, error: string) => NextResponse.json({ code, error }, { status, headers })
const denied = () => failure(403, 'NOT_ACCESSIBLE', 'تعذّر تأكيد الامتحان لهذا الحساب والبرنامج.')
const refresh = () => failure(409, 'TARGET_REFRESH_REQUIRED', 'ما قدرت أحدّد نفس الامتحان من القائمة المعروضة. حدّث قائمة امتحاناتك واختره مرة أخرى.')
const unavailable = () => failure(503, 'UNAVAILABLE', 'تعذّر التحقق من سجل الالتماس الآن. أعد المحاولة قبل تقديم أي طلب.')

// An explicit click may prepare a form, never start an exam, create an
// appeal, approve a decision or send a notification. The existing official
// service alone receives the student's reason and final confirmation.
export async function POST(req: NextRequest) {
  if (req.headers.get('sec-fetch-site') === 'cross-site' ||
      !/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type') || '')) {
    return failure(400, 'INVALID_INPUT', 'افتح مراجعة الالتماس من ركن الامتحانات.')
  }

  const input = requestBody.safeParse(await req.json().catch(() => null))
  if (!input.success) return failure(400, 'INVALID_INPUT', 'حدّد امتحانًا واحدًا من القائمة المعروضة.')
  const { programId, conversationId, desk, examReference, ordinal } = input.data
  try {
    const session = await getVerifiedStudentCampusSession()
    if (!session) return denied()
    const limited = await campusRateLimitResponse(req, 'office', headers, session.actorId)
    if (limited) return limited

    const enrollment = await db.enrollment.findUnique({
      where: { userId_programId: { userId: session.actorId, programId } },
      select: { id: true },
    })
    if (!enrollment) return denied()
    const scope = {...session,programId,conversationId:enrollmentBoundExamConversation(conversationId,enrollment.id),
      desk:desk==='faculty-exams'?'exams-appeals':desk}
    const snapshot = await loadCampusExamReference(db, scope, examReference)
    if (!snapshot) return refresh()
    const record = await readCampusExamFacts(programId,{kind:'programme',actorId:session.actorId,role:'STUDENT',programId,
      enrollmentIds:[enrollment.id],enrollmentPairs:[{enrollmentId:enrollment.id,programId}],admissionIds:[]})
    if (record.status === 'unavailable') return unavailable()
    if (record.status !== 'ok') return denied()
    const [target] = resolveCampusExamTargets(scope, snapshot, record.facts, [{ name: 'exams.appeal_eligibility', ordinal }])
    const exam = target.facts[0]
    if (target.status !== 'ok' || !exam) return refresh()
    if (exam.kind !== 'UNIT' || !exam.unitId || exam.status !== 'BLOCKED' ||
        exam.blockedBy !== 'UNIT_WINDOW_ENDED' || exam.actionHint !== 'appeal') {
      return failure(409, 'NOT_ELIGIBLE', 'التماس إعادة فتح هذه الوحدة غير متاح وفق سجل الامتحان الحالي.')
    }

    const pending = await db.reopenAppeal.findFirst({
      where: { enrollmentId: enrollment.id, userId: session.actorId, programId, unitId: exam.unitId,
        semester: exam.semester, status: 'PENDING' },
      select: { id: true },
    })
    const fresh=await db.enrollment.findUnique({where:{userId_programId:{userId:session.actorId,programId}},select:{id:true}})
    if(!fresh||fresh.id!==enrollment.id)return refresh()
    if (pending) return failure(409, 'APPEAL_ALREADY_PENDING', 'التماس هذه الوحدة قيد المراجعة بالفعل. لم يُرسل طلب جديد.')
    return NextResponse.json({ ok: true, review: {
      title: exam.title, programId, unitId: exam.unitId, semester: exam.semester,
    } }, { headers })
  } catch {
    return unavailable()
  }
}
