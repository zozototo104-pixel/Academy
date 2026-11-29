import { announcementVideoDescriptor } from './site-announcements-core'
import type { AnnouncementVideoDescriptor } from './site-announcements-core'
import { parseVideoUrl } from './lectures/video-embed'

// هوية التبويب في لوحة الطالب.
export const STUDENT_GUIDE_VIDEO_TAB_VALUE = 'guide'
export const STUDENT_GUIDE_VIDEO_TAB_LABEL = 'شرح خطوات الدراسة واجتياز الامتحانات في المنصة'

// دبلوم إدارة الموارد البشرية — البرنامج الذي صُوّر فيه فيديو الدليل (v5).
// صفحة البرنامج الحي: /dashboard/program/cmuar5nte0034gm8hyfalpqrc
export const STUDENT_GUIDE_VIDEO_PROGRAM_ID = 'cmuar5nte0034gm8hyfalpqrc'

// النص الافتراضي للمقدمة الكتابية داخل التبويب. يُعرض في لوحة الإدارة
// كنص أولي عند عدم وجود دليل محفوظ، ويمكن للإدارة تعديله في أي وقت.
export const DEFAULT_STUDENT_GUIDE_VIDEO_INTRO =
  'هذا الفيديو يشرح لك خطوة بخطوة كيف تدرس من خلال المنصة: أين تجد كتبك، وكيف تحضر المحاضرات واللقاءات، وكيف تقرأ الوحدات وتسجل إكمالها، وكيف تحل الواجبات وامتحانات الوحدات وامتحان الفصل، وكيف ترفع نتيجتك للاعتماد، وكيف تتابع إشعاراتك وتتواصل مع المشرف الذكي وإدارة الأكاديمية. مدة الفيديو 11 دقيقة. شاهده كاملاً قبل أن تبدأ الدراسة، وارجع إليه كلما احتجت إلى خطوة معينة.'

export type StudentGuideVideo = {
  active: boolean
  introText: string
  videoUrl: string | null
  updatedAt: string
}

export type StudentGuideVideoInput = {
  active?: unknown
  introText?: unknown
  videoUrl?: unknown
}

const MAX_INTRO_LENGTH = 5000

function longText(value: unknown): string {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim()
}

// رابط فيديو صالح = https يفهمه محلل الفيديو (ملف مباشر mp4/webm/mov/m3u8
// أو منصة معروفة مثل يوتيوب) — نفس قاعدة إعلانات الموقع.
function normalizeVideoUrl(value: unknown): string | null {
  const raw = String(value ?? '').trim()
  if (!raw) return null
  const parsed = parseVideoUrl(raw)
  if (!parsed || parsed.source === 'EXTERNAL') throw new Error('رابط الفيديو غير صالح')
  return parsed.originalUrl
}

export function guideVideoDescriptor(videoUrl?: string | null): AnnouncementVideoDescriptor | null {
  return announcementVideoDescriptor(videoUrl)
}

export function parseStudentGuideVideoValue(value: unknown): StudentGuideVideo | null {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value || 'null') : value
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const source = parsed as Record<string, unknown>
    let videoUrl: string | null = null
    try {
      videoUrl = normalizeVideoUrl(source.videoUrl)
    } catch {
      videoUrl = null
    }
    const introText = longText(source.introText).slice(0, MAX_INTRO_LENGTH)
    return {
      active: source.active === true,
      introText,
      videoUrl,
      updatedAt:
        typeof source.updatedAt === 'string' && source.updatedAt.trim()
          ? new Date(source.updatedAt).toISOString()
          : new Date().toISOString(),
    }
  } catch {
    return null
  }
}

export function validateStudentGuideVideoInput(
  input: StudentGuideVideoInput,
  existing?: StudentGuideVideo | null,
): StudentGuideVideo {
  const now = new Date().toISOString()
  const active =
    'active' in input
      ? input.active === true || String(input.active).toLowerCase() === 'true'
      : existing?.active ?? false
  const introText = 'introText' in input ? longText(input.introText) : existing?.introText ?? ''
  const videoUrl = 'videoUrl' in input ? normalizeVideoUrl(input.videoUrl) : existing?.videoUrl ?? null

  if (introText.length > MAX_INTRO_LENGTH) throw new Error('نص المقدمة يجب ألا يتجاوز 5000 حرف')
  if (/[<>]/.test(introText)) throw new Error('نص المقدمة يجب أن يكون نصاً عادياً بدون HTML')
  if (active && !videoUrl) throw new Error('رابط الفيديو مطلوب لتفعيل الدليل')

  return { active, introText, videoUrl, updatedAt: now }
}

// التبويب لا يظهر أبداً بلا فيديو مفعّل وصالح للعرض داخل المنصة.
// رابط خارجي غير معروف (EXTERNAL) لا يُعرض في المشغّل فلا يُحتسب.
export function isStudentGuideVideoVisible(guide: StudentGuideVideo | null): boolean {
  if (!guide || !guide.active || !guide.videoUrl) return false
  const descriptor = guideVideoDescriptor(guide.videoUrl)
  return !!descriptor && descriptor.kind !== 'external'
}
