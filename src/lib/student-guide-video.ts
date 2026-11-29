import { revalidateTag } from 'next/cache'
import { db } from '@/lib/db'
import { parseStudentGuideVideoValue, validateStudentGuideVideoInput } from '@/lib/student-guide-video-core'
import type { StudentGuideVideo, StudentGuideVideoInput } from '@/lib/student-guide-video-core'
export * from '@/lib/student-guide-video-core'

export const STUDENT_GUIDE_VIDEO_KEY = 'STUDENT_GUIDE_VIDEO'
export const STUDENT_GUIDE_VIDEO_CACHE_TAG = 'student-guide-video'

export async function readStudentGuideVideo(): Promise<StudentGuideVideo | null> {
  const row = await db.setting.findUnique({ where: { key: STUDENT_GUIDE_VIDEO_KEY } })
  return parseStudentGuideVideoValue(row?.value || 'null')
}

export async function writeStudentGuideVideo(input: StudentGuideVideoInput): Promise<StudentGuideVideo> {
  const existing = await readStudentGuideVideo()
  const next = validateStudentGuideVideoInput(input, existing)
  await db.setting.upsert({
    where: { key: STUDENT_GUIDE_VIDEO_KEY },
    create: { key: STUDENT_GUIDE_VIDEO_KEY, value: JSON.stringify(next) },
    update: { value: JSON.stringify(next) },
  })
  revalidateTag(STUDENT_GUIDE_VIDEO_CACHE_TAG, { expire: 0 })
  return next
}
