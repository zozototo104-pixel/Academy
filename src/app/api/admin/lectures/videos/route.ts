import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { db } from '@/lib/db'
import { canManageCohortAudience, resolveVideoAudience } from '@/lib/lectures/cohort-audience'
import { isLecturesEnabled } from '@/lib/lectures/config'
import { auditLecture, canManageProgram, programLecturesEnabled, requireLectureManager } from '@/lib/lectures/manage'
import { parseVideoUrl } from '@/lib/lectures/video-embed'

const VIDEO_SOURCES = [
  'YOUTUBE',
  'VIMEO',
  'DRIVE',
  'FACEBOOK',
  'DAILYMOTION',
  'LOOM',
  'BUNNY',
  'CLOUDFLARE',
  'MP4',
  'WEBM',
  'HLS',
  'S3',
  'EXTERNAL',
] as const

const createVideoSchema = z
  .object({
    programId: z.string().min(1),
    cohortId: z.string().min(1).optional(),
    unitId: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(),
    title: z.string().min(1).max(200),
    description: z.string().max(2000).optional(),
    source: z.enum(VIDEO_SOURCES).optional(),
    url: z.string().url().max(2000),
    provider: z.string().max(50).optional(),
    embedId: z.string().max(200).optional(),
    thumbnailUrl: z.string().url().max(2000).refine((v) => {
      try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password } catch { return false }
    }, 'رابط HTTPS صالح مطلوب').optional(),
    originalUrl: z.string().url().max(2000).refine((v) => {
      try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password } catch { return false }
    }, 'رابط HTTPS صالح مطلوب').optional(),
    mimeType: z.string().max(100).optional(),
    durationSec: z.number().int().min(0).optional(),
    order: z.number().int().min(0).optional(),
  })

// POST /api/admin/lectures/videos — إنشاء مورد فيديو كمسودة. الرابط
// يُحلَّل سيرفريًا (L6): يُكتشف المزود والمعرّف والصورة المصغرة تلقائيًا
// ما لم يحدّدها الأدمن، والروابط غير الآمنة تُرفض. لا يظهر للطلاب قبل
// النشر.
export async function POST(req: NextRequest) {
  try {
    const actor = await requireLectureManager()
    if (!isLecturesEnabled()) {
      return NextResponse.json({ error: 'المحاضرات غير مفعّلة حاليًا' }, { status: 404 })
    }
    const rawBody: unknown = await req.json().catch(() => null)
    // S-01L: مفاتيح التخزين والحجوم لا تُقبل يدويًا أبدًا — فيديوهات
    // التخزين الخاص تولد حصرًا من الرفع المباشر (init ثم confirm)،
    // وإلا أمكن الإشارة إلى أي ملف في التخزين وتزوير تأكيد رفعه.
    if (
      rawBody !== null &&
      typeof rawBody === 'object' &&
      ('storageKey' in rawBody || 'sizeBytes' in rawBody)
    ) {
      return NextResponse.json(
        { error: 'لا تُقبل مفاتيح التخزين أو الأحجام يدويًا — فيديوهات التخزين تُنشأ من الرفع المباشر حصرًا' },
        { status: 400 },
      )
    }
    const parsed = createVideoSchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json({ error: 'بيانات غير صالحة', issues: parsed.error.issues }, { status: 400 })
    }
    const input = parsed.data
    const program = await db.program.findUnique({ where: { id: input.programId }, select: { id: true } })
    if (!program) return NextResponse.json({ error: 'البرنامج غير موجود' }, { status: 404 })
    if (!programLecturesEnabled(input.programId)) {
      return NextResponse.json({ error: 'المحاضرات غير مفعّلة لهذا البرنامج' }, { status: 403 })
    }
    const audience = await resolveVideoAudience(input.programId, input.cohortId, input.sessionId)
    if (!audience.ok) return NextResponse.json({ error: 'اللقاء أو الدفعة لا يطابقان نطاق الفيديو' }, { status: 400 })
    if (audience.cohortId ? !(await canManageCohortAudience(actor, {programId:input.programId,cohortId:audience.cohortId})) : !(await canManageProgram(actor, input.programId))) {
      return NextResponse.json({ error: 'لا تملك صلاحية إدارة فيديوهات هذا البرنامج' }, { status: 403 })
    }
    if (input.unitId) {
      const unit = await db.unit.findFirst({ where: { id: input.unitId, programId: input.programId }, select: { id: true } })
      if (!unit) return NextResponse.json({ error: 'الوحدة لا تنتمي لهذا البرنامج' }, { status: 400 })
    }
    if (input.sessionId) {
      const session = await db.lectureSession.findFirst({
        where: { id: input.sessionId, series: { programId: input.programId } },
        select: { id: true },
      })
      if (!session) return NextResponse.json({ error: 'اللقاء لا ينتمي لهذا البرنامج' }, { status: 400 })
    }
    // تحليل الرابط سيرفريًا: الرفض عند عدم الأمان، والتعبئة التلقائية
    // للمزود والمعرّف والمصغّرة عندما لا يحدّدها الأدمن صراحة.
    const detected = input.url ? parseVideoUrl(input.url) : null
    if (input.url && !detected) {
      return NextResponse.json({ error: 'الرابط غير آمن أو غير صالح' }, { status: 400 })
    }
    const source = input.source ?? detected?.source ?? 'EXTERNAL'
    if (source === 'S3') {
      return NextResponse.json(
        { error: 'فيديوهات التخزين الخاص تُنشأ من الرفع المباشر حصرًا' },
        { status: 400 },
      )
    }
    const fromDetected = detected && detected.source === source ? detected : null
    const video = await db.lectureVideoResource.create({
      data: {
        programId: input.programId,
        unitId: input.unitId ?? null,
        sessionId: input.sessionId ?? null,
        ...(audience.cohortId ? { cohortId: audience.cohortId } : {}),
        title: input.title,
        description: input.description ?? null,
        source,
        url: input.url,
        storageKey: null,
        provider: input.provider ?? null,
        embedId: input.embedId ?? fromDetected?.embedId ?? null,
        thumbnailUrl: input.thumbnailUrl ?? fromDetected?.thumbnailUrl ?? null,
        originalUrl: input.originalUrl ?? input.url ?? null,
        mimeType: input.mimeType ?? null,
        sizeBytes: null,
        durationSec: input.durationSec ?? null,
        order: input.order ?? 0,
        status: 'DRAFT',
      },
    })
    await auditLecture(actor, 'LECTURE_VIDEO_CREATED', 'LectureVideoResource', video.id, {
      programId: input.programId,
      source,
    })
    return NextResponse.json(
      { video: { ...video, sizeBytes: video.sizeBytes === null ? null : Number(video.sizeBytes) } },
      { status: 201 },
    )
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'غير مصرّح' }, { status: 401 })
    }
    return NextResponse.json({ error: 'خطأ في إنشاء الفيديو' }, { status: 500 })
  }
}
