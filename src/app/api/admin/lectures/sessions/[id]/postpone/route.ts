import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { db } from '@/lib/db'
import { auditLecture, canManageSession, getLectureRecipientIds, notifyProgramStudents, requireLectureManager } from '@/lib/lectures/manage'
import { externalLectureZoomDisabled, isExternalLectureZoomBlocked, isLecturesEnabled } from '@/lib/lectures/config'

const postponeSchema = z.object({
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime().optional(),
})

function formatWhen(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(date)
  } catch {
    return date.toISOString()
  }
}

// POST /api/admin/lectures/sessions/[id]/postpone — التأجيل يبقي اللقاء
// الأصلي بحالة RESCHEDULED بسجلّه التاريخي، ويولّد لقاء بديلًا بالموعد
// الجديد، ويُعلم طلاب البرنامج بالموعدين.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireLectureManager()
    if (!isLecturesEnabled()) {
      return NextResponse.json({ error: 'المحاضرات غير مفعّلة حاليًا' }, { status: 404 })
    }
    const { id } = await params
    const parsed = postponeSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'بيانات غير صالحة', issues: parsed.error.issues }, { status: 400 })
    }
    const session = await db.lectureSession.findUnique({
      where: { id },
      include: { series: { select: { supervisorId: true, programId: true, cohortId: true, timezone: true } } },
    })
    if (!session) return NextResponse.json({ error: 'اللقاء غير موجود' }, { status: 404 })
    if (!canManageSession(actor, session, session.series)) {
      return NextResponse.json({ error: 'لا تملك صلاحية إدارة هذا اللقاء' }, { status: 403 })
    }
    if (isExternalLectureZoomBlocked(session.provider)) return NextResponse.json(externalLectureZoomDisabled, { status: 409 })
    if (session.status === 'CANCELLED') {
      return NextResponse.json({ error: 'لا يمكن تأجيل لقاء ملغي' }, { status: 400 })
    }
    if (session.status === 'RESCHEDULED') {
      return NextResponse.json({ error: 'هذا اللقاء مؤجل أصلًا؛ أجّل اللقاء البديل' }, { status: 409 })
    }

    const newStartsAt = new Date(parsed.data.startsAt)
    if(session.series.cohortId){
      const cohort=await db.learningCohort.findFirst({where:{id:session.series.cohortId,programId:session.series.programId,status:'SCHEDULE_APPROVED'},select:{activatedAt:true,scheduledStartAt:true}})
      if(!cohort||(!cohort.activatedAt&&(!cohort.scheduledStartAt||newStartsAt<cohort.scheduledStartAt)))return NextResponse.json({error:'لا يجوز تأجيل اللقاء إلى ما قبل موعد الدفعة المعتمد'},{status:400})
    }
    const durationMs = session.endsAt.getTime() - session.startsAt.getTime()
    const newEndsAt = parsed.data.endsAt ? new Date(parsed.data.endsAt) : new Date(newStartsAt.getTime() + durationMs)
    if (newEndsAt.getTime() <= newStartsAt.getTime()) {
      return NextResponse.json({ error: 'وقت النهاية يجب أن يكون بعد وقت البداية' }, { status: 400 })
    }

    // Claim the unchanged original before creating a replacement. A competing
    // writer gets no row, and a failed create rolls the claim back.
    const replacement = await db.$transaction(async (tx) => {
      const claimed = await tx.lectureSession.updateMany({
        where: { id, status: session.status, updatedAt: session.updatedAt },
        data: { status: 'RESCHEDULED', updatedById: actor.id },
      })
      if (claimed.count !== 1) return null
      return tx.lectureSession.create({
        data: {
          seriesId: session.seriesId,
          lecturerId: session.lecturerId,
          title: session.title,
          description: session.description,
          startsAt: newStartsAt,
          endsAt: newEndsAt,
          deliveryMode: session.deliveryMode,
          provider: session.provider,
          meetingUrl: session.meetingUrl,
          meetingPasscode: session.meetingPasscode,
          status: 'SCHEDULED',
        },
      })
    })
    if (!replacement) {
      return NextResponse.json({ error: 'تغيّر اللقاء أثناء التأجيل. حدّث القائمة قبل إعادة المحاولة.' }, { status: 409 })
    }

    const tz = session.series.timezone
    await notifyProgramStudents(session.series.programId, {
      type: 'LECTURE_POSTPONED',
      title: 'تأجيل محاضرة',
      body: `تأجلت محاضرة «${session.title}» من ${formatWhen(session.startsAt, tz)} إلى ${formatWhen(newStartsAt, tz)}.`,
      emailSubject: 'تأجيل محاضرة في برنامجك',
    }, session.series.cohortId ? await getLectureRecipientIds(session.series.programId, session.series.cohortId) : undefined)
    await auditLecture(actor, 'LECTURE_SESSION_POSTPONED', 'LectureSession', id, {
      from: session.startsAt.toISOString(),
      to: newStartsAt.toISOString(),
      replacementId: replacement.id,
    })
    return NextResponse.json({ postponedFromId: id, session: replacement })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'غير مصرّح' }, { status: 401 })
    }
    return NextResponse.json({ error: 'خطأ في تأجيل اللقاء' }, { status: 500 })
  }
}
