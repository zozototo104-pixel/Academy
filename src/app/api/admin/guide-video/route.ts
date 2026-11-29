import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { canManageSiteAnnouncements } from '@/lib/site-announcements'
import {
  STUDENT_GUIDE_VIDEO_KEY,
  readStudentGuideVideo,
  writeStudentGuideVideo,
} from '@/lib/student-guide-video'

async function requireGuideVideoAdmin() {
  const user = await getCurrentUser()
  if (!user) return { user: null, error: NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 }) }
  if (!canManageSiteAnnouncements(user)) return { user: null, error: NextResponse.json({ error: 'FORBIDDEN' }, { status: 403 }) }
  return { user, error: null }
}

function jsonError(error: unknown, status = 400) {
  const message = error instanceof Error ? error.message : 'تعذر تنفيذ العملية'
  return NextResponse.json({ error: message }, { status })
}

export async function GET() {
  try {
    const auth = await requireGuideVideoAdmin()
    if (auth.error || !auth.user) return auth.error || NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 })
    const guide = await readStudentGuideVideo()
    return NextResponse.json({ guide })
  } catch (error) {
    return jsonError(error, 500)
  }
}

export async function PUT(req: NextRequest) {
  try {
    const auth = await requireGuideVideoAdmin()
    if (auth.error || !auth.user) return auth.error || NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 })
    const body = await req.json()
    const guide = await writeStudentGuideVideo(body ?? {})
    await audit(auth.user, 'SYSTEM_UPDATE', 'STUDENT_GUIDE_VIDEO', STUDENT_GUIDE_VIDEO_KEY, 'حفظ فيديو دليل الطالب')
    return NextResponse.json({ guide })
  } catch (error) {
    return jsonError(error)
  }
}
