import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { enrollmentArchiveMode, studyPeriodFields } from '@/lib/enrollment-status'
import {
  STUDENT_GUIDE_VIDEO_PROGRAM_ID,
  guideVideoDescriptor,
  isStudentGuideVideoVisible,
  readStudentGuideVideo,
} from '@/lib/student-guide-video'

// GET /api/my/guide-video — فيديو دليل الطالب لبرنامج إدارة الموارد البشرية فقط.
// يرجع 404 عند غياب تسجيل نشط في البرنامج أو غياب دليل مفعّل، فيبقى التبويب
// مخفيًا تمامًا بدل أن يظهر تبويبًا ميتًا.
export async function GET(req: NextRequest) {
  try {
    const user = await requireUser()
    const programId = req.nextUrl.searchParams.get('programId')
    if (programId && programId !== STUDENT_GUIDE_VIDEO_PROGRAM_ID) {
      return NextResponse.json({ error: 'دليل الدراسة غير متاح لهذا البرنامج' }, { status: 404 })
    }
    const enrollment = await db.enrollment.findFirst({
      where: { userId: user.id, programId: STUDENT_GUIDE_VIDEO_PROGRAM_ID, status: 'ACTIVE' },
      select: { id: true, status: true, createdAt: true, academicStartedAt: true, extensionDays: true, renewedUntil: true, certificateNo: true, program: { select: studyPeriodFields } },
    })
    if (!enrollment || enrollmentArchiveMode(enrollment)) {
      return NextResponse.json({ error: 'دليل الدراسة غير متاح لبرامجك حاليًا' }, { status: 404 })
    }
    const guide = await readStudentGuideVideo()
    if (!isStudentGuideVideoVisible(guide) || !guide?.videoUrl) {
      return NextResponse.json({ error: 'دليل الدراسة غير متاح حاليًا' }, { status: 404 })
    }
    return NextResponse.json({
      guide: {
        introText: guide.introText,
        videoUrl: guide.videoUrl,
        descriptor: guideVideoDescriptor(guide.videoUrl),
      },
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    return NextResponse.json({ error: 'خطأ في تحميل دليل الدراسة' }, { status: 500 })
  }
}
