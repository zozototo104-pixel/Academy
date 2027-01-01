import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { db } from '@/lib/db'
import { externalLectureZoomDisabled, isExternalLectureZoomBlocked, isLecturesEnabled } from '@/lib/lectures/config'
import { getCohortSchedulingAudience } from '@/lib/lectures/cohort-audience'
import {
  auditLecture,
  canManageProgram,
  getProgramStudentIds,
  isAdmin,
  notifyProgramStudents,
  programLecturesEnabled,
  requireLectureManager,
} from '@/lib/lectures/manage'
import { canAccessProgram, supervisorProgramIds, supervisorStudentIds } from '@/lib/supervisor-scope'
import {
  generateWeeklyOccurrences,
  isValidDateYmd,
  isValidTimeHm,
  isValidTimeZone,
  weekdayOf,
  zonedTimeToUtc,
} from '@/lib/lectures/recurrence'

const createSeriesSchema = z.object({
  programId: z.string().min(1),
  cohortId: z.string().min(1).optional(),
  unitId: z.string().min(1).optional(),
  supervisorId: z.string().min(1).optional(),
  // خيار «تبديل المشرف بعد أول لقاء» (إدارة فقط): اللقاءات من الثاني
  // فصاعدًا تُسند لهذا المشرف كمحاضر خاص لكل لقاء.
  secondSupervisorId: z.string().min(1).optional(),
  title: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  timezone: z.string().refine(isValidTimeZone, 'منطقة زمنية غير صالحة'),
  durationMin: z.number().int().min(5).max(600),
  deliveryMode: z.enum(['EXTERNAL_LINK', 'RECORDED_ONLY']).default('EXTERNAL_LINK'),
  provider: z.enum(['ZOOM', 'ZOOM_EXTERNAL', 'MEET', 'TEAMS', 'OTHER']).default('OTHER'),
  meetingUrl: z.string().url().max(1000).refine((v) => {
    try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password } catch { return false }
  }, 'يجب أن يكون رابط الاجتماع بصيغة HTTPS').optional(),
  meetingPasscode: z.string().max(100).optional(),
  recurring: z.boolean().default(false),
  startDate: z.string().refine(isValidDateYmd, 'تاريخ غير صالح'),
  timeOfDay: z.string().refine(isValidTimeHm, 'وقت غير صالح'),
  endDate: z.string().refine(isValidDateYmd, 'تاريخ غير صالح').optional(),
  occurrenceCount: z.number().int().min(1).max(52).optional(),
})

// POST /api/admin/lectures/series — إنشاء سلسلة (أو محاضرة منفردة) وتوليد
// لقاءاتها أسبوعيًا بالمنطقة الزمنية للسلسلة عند التكرار.
export async function POST(req: NextRequest) {
  try {
    const actor = await requireLectureManager()
    if (!isLecturesEnabled()) {
      return NextResponse.json({ error: 'المحاضرات غير مفعّلة حاليًا' }, { status: 404 })
    }
    const parsed = createSeriesSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'بيانات غير صالحة', issues: parsed.error.issues }, { status: 400 })
    }
    const input = parsed.data
    if (isExternalLectureZoomBlocked(input.provider)) return NextResponse.json(externalLectureZoomDisabled, { status: 409 })

    const program = await db.program.findUnique({ where: { id: input.programId }, select: { id: true, titleAr: true } })
    if (!program) return NextResponse.json({ error: 'البرنامج غير موجود' }, { status: 404 })
    if (!programLecturesEnabled(input.programId)) {
      return NextResponse.json({ error: 'المحاضرات غير مفعّلة لهذا البرنامج' }, { status: 403 })
    }

    const audience=input.cohortId?await getCohortSchedulingAudience(actor,input):null
    if(input.cohortId&&!audience)return NextResponse.json({error:'الدفعة غير متاحة أو لم يعتمد موعدها'}, {status:403})
    const supervisorId = input.supervisorId ?? actor.id
    if (!isAdmin(actor) && supervisorId !== actor.id) {
      return NextResponse.json({ error: 'المشرف يستطيع إنشاء سلاسل لنفسه فقط' }, { status: 403 })
    }
    // R-01 (2026-11-13): المشرف لا يمنح نفسه نطاقًا جديدًا — إنشاء سلسلة
    // في برنامج يشترط صلاحية قائمة عليه أصلًا: إما أنه معيّن مشرفًا على
    // البرنامج (طلب التحاق عيّنته الإدارة عليه) أو يملك سلسلة فيه.
    // التعيين وحده لا يمنح إدارة الفيديوهات — تلك تبقى بملكية السلسلة
    // (canManageProgram) ولا تتوسع هنا.
    if (
      !isAdmin(actor) && !input.cohortId &&
      !(await canManageProgram(actor, input.programId)) &&
      !(await canAccessProgram(actor, input.programId))
    ) {
      return NextResponse.json(
        { error: 'لا تملك صلاحية إنشاء سلسلة في هذا البرنامج — البرنامج ليس ضمن برامجك المعيّنة ولا تملك فيه سلسلة' },
        { status: 403 },
      )
    }
    // R-04: المشرف المسند يجب أن يكون دوره فعليًا مشرفًا أو أدمن.
    const supervisor = await db.user.findUnique({ where: { id: supervisorId }, select: { id: true, role: true } })
    if (!supervisor) return NextResponse.json({ error: 'المشرف غير موجود' }, { status: 400 })
    if (supervisor.role !== 'SUPERVISOR' && supervisor.role !== 'ADMIN') {
      return NextResponse.json({ error: 'المستخدم المختار ليس مشرفًا' }, { status: 400 })
    }

    if (input.secondSupervisorId) {
      if (!isAdmin(actor)) {
        return NextResponse.json({ error: 'تبديل المشرف بعد أول لقاء من صلاحيات الإدارة' }, { status: 403 })
      }
      if (input.secondSupervisorId === supervisorId) {
        return NextResponse.json({ error: 'المشرف البديل يجب أن يكون غير مشرف اللقاء الأول' }, { status: 400 })
      }
      const second = await db.user.findUnique({ where: { id: input.secondSupervisorId }, select: { id: true, role: true } })
      if (!second) return NextResponse.json({ error: 'المشرف البديل غير موجود' }, { status: 400 })
      if (second.role !== 'SUPERVISOR' && second.role !== 'ADMIN') {
        return NextResponse.json({ error: 'المستخدم المختار كبديل ليس مشرفًا' }, { status: 400 })
      }
    }

    if (input.unitId) {
      const unit = await db.unit.findFirst({ where: { id: input.unitId, programId: input.programId }, select: { id: true } })
      if (!unit) return NextResponse.json({ error: 'الوحدة لا تنتمي لهذا البرنامج' }, { status: 400 })
    }

    if (input.deliveryMode === 'EXTERNAL_LINK' && (input.meetingUrl || input.provider === 'ZOOM_EXTERNAL')) {
      const { lectureZoomConfigurationProblem } = await import('@/lib/defense-zoom-sdk')
      const problem = lectureZoomConfigurationProblem(input.meetingUrl, input.meetingPasscode, input.provider ?? 'OTHER')
      if (problem) return NextResponse.json(problem, { status: 400 })
    }

    const startsList = input.recurring
      ? generateWeeklyOccurrences({
          startDate: input.startDate,
          timeOfDay: input.timeOfDay,
          timeZone: input.timezone,
          endDate: input.endDate,
          count: input.occurrenceCount,
        })
      : [zonedTimeToUtc(input.startDate, input.timeOfDay, input.timezone)]
    if (!startsList.length) {
      return NextResponse.json({ error: 'لا توجد لقاءات ضمن النطاق المحدد' }, { status: 400 })
    }

    if(audience&&!audience.activatedAt&&(!audience.scheduledStartAt||startsList.some(start=>start<audience.scheduledStartAt!)))return NextResponse.json({error:'لا يجوز جدولة محاضرة قبل موعد بدء الدفعة المعتمد'},{status:400})

    // R-07: إنشاء السلسلة ولقاءاتها في معاملة واحدة — لا سلسلة يتيمة
    // بلا لقاءات عند فشل جزئي.
    const series = await db.$transaction(async (tx) => {
      const created = await tx.lectureSeries.create({
        data: {
          programId: input.programId,
          ...(input.cohortId ? { cohortId: input.cohortId } : {}),
          unitId: input.unitId ?? null,
          supervisorId,
          createdById: actor.id,
          title: input.title,
          description: input.description ?? null,
          weekday: input.recurring ? weekdayOf(input.startDate) : null,
          timeOfDay: input.timeOfDay,
          timezone: input.timezone,
          durationMin: input.durationMin,
          recurring: input.recurring,
          active: true,
        },
      })
      await tx.lectureSession.createMany({
        data: startsList.map((startsAt, idx) => ({
          seriesId: created.id,
          // أول لقاء يتبع مشرف السلسلة؛ وإن فُعّل التبديل فمن الثاني
          // فصاعدًا لكل لقاء محاضره البديل — يظهر بصفحته مباشرة.
          lecturerId: idx === 0 ? null : (input.secondSupervisorId ?? null),
          title: input.title,
          description: input.description ?? null,
          startsAt,
          endsAt: new Date(startsAt.getTime() + input.durationMin * 60_000),
          deliveryMode: input.deliveryMode,
          provider: input.provider,
          meetingUrl: input.meetingUrl ?? null,
          meetingPasscode: input.meetingPasscode ?? null,
          status: 'SCHEDULED' as const,
        })),
      })
      return created
    })

    const first = startsList[0]
    // نطاق الإشعار: الأدمن يشعر كل طلاب البرنامج؛ أما المشرف فيشعر طلابه
    // المعيّنين عليه والمسجّلين فعليًا في البرنامج فقط — تقاطع مشتق
    // سيرفريًا من التعيينات والتسجيلات النشطة، لا من أي قائمة يرسلها العميل.
    let notifyIds: string[] | undefined
    if (input.cohortId) {
      notifyIds = await getProgramStudentIds(input.programId, input.cohortId)
    } else if (!isAdmin(actor)) {
      const [assigned, active] = await Promise.all([
        supervisorStudentIds(actor, input.programId),
        getProgramStudentIds(input.programId),
      ])
      const assignedSet = new Set(assigned)
      notifyIds = active.filter((id) => assignedSet.has(id))
    }
    await notifyProgramStudents(
      input.programId,
      {
        type: input.recurring ? 'LECTURE_SERIES_CREATED' : 'LECTURE_CREATED',
        title: input.recurring ? 'سلسلة محاضرات جديدة' : 'محاضرة جديدة',
        body: `أُضيفت «${input.title}» إلى برنامج «${program.titleAr}». أول لقاء: ${first.toISOString()}${input.recurring ? `، وعدد اللقاءات ${startsList.length}` : ''}.`,
        emailSubject: input.recurring ? 'سلسلة محاضرات جديدة في برنامجك' : 'محاضرة جديدة في برنامجك',
      },
      notifyIds,
    )
    await auditLecture(actor, 'LECTURE_SERIES_CREATED', 'LectureSeries', series.id, {
      programId: input.programId,
      recurring: input.recurring,
      sessions: startsList.length,
    })

    return NextResponse.json({ series, sessionsCreated: startsList.length }, { status: 201 })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'غير مصرّح' }, { status: 401 })
    }
    return NextResponse.json({ error: 'خطأ في إنشاء السلسلة' }, { status: 500 })
  }
}

// GET /api/admin/lectures/series — الأدمن يرى الكل، والمشرف يرى سلاسله فقط.
export async function GET(req: NextRequest) {
  try {
    const actor = await requireLectureManager()
    if (!isLecturesEnabled()) {
      return NextResponse.json({ error: 'المحاضرات غير مفعّلة حاليًا' }, { status: 404 })
    }
    const programId = req.nextUrl.searchParams.get('programId') ?? undefined
    const series = await db.lectureSeries.findMany({
      where: {
        ...(programId ? { programId } : {}),
        ...(isAdmin(actor) ? {} : { supervisorId: actor.id }),
      },
      orderBy: { createdAt: 'desc' },
      include: {
        program: { select: { titleAr: true } },
        supervisor: { select: { name: true } },
        _count: { select: { sessions: true } },
      },
    })
    // للسطح الإشرافي: برامج المشرف المعيّن عليها — ليظهر برنامج بلا
    // سلاسل بعد في قائمة إنشاء السلسلة (الإنشاء نفسه يتحقق منه POST).
    const assignedProgramIds = isAdmin(actor) ? undefined : await supervisorProgramIds(actor)
    const cohortProgramIds=isAdmin(actor)?undefined:(await db.programLearningPlan.findMany({where:{supervisorId:actor.id,status:'APPROVED',deferredEnrollmentEnabled:true},select:{programId:true}})).map(p=>p.programId)
    return NextResponse.json({ series, ...(assignedProgramIds ? { assignedProgramIds, cohortProgramIds } : {}) })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'غير مصرّح' }, { status: 401 })
    }
    return NextResponse.json({ error: 'خطأ في تحميل السلاسل' }, { status: 500 })
  }
}
