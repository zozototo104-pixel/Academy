import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_STUDENT_GUIDE_VIDEO_INTRO,
  STUDENT_GUIDE_VIDEO_PROGRAM_ID,
  STUDENT_GUIDE_VIDEO_TAB_LABEL,
  STUDENT_GUIDE_VIDEO_TAB_VALUE,
  guideVideoDescriptor,
  isStudentGuideVideoVisible,
  parseStudentGuideVideoValue,
  validateStudentGuideVideoInput,
  type StudentGuideVideo,
} from '../../src/lib/student-guide-video-core'

const MP4_URL = 'https://example.com/media/guide.mp4'

function guide(patch: Partial<StudentGuideVideo> = {}): StudentGuideVideo {
  return {
    active: patch.active ?? true,
    introText: patch.introText ?? 'مقدمة الدليل',
    videoUrl: 'videoUrl' in patch ? patch.videoUrl ?? null : MP4_URL,
    updatedAt: patch.updatedAt || '2026-11-29T10:00:00.000Z',
  }
}

describe('student guide video validation', () => {
  test('an active guide requires a playable video URL', () => {
    expect(() => validateStudentGuideVideoInput({ active: true, introText: 'مقدمة', videoUrl: null })).toThrow(
      'رابط الفيديو مطلوب لتفعيل الدليل',
    )
    expect(() => validateStudentGuideVideoInput({ active: true, introText: 'مقدمة', videoUrl: '' })).toThrow(
      'رابط الفيديو مطلوب لتفعيل الدليل',
    )
    expect(validateStudentGuideVideoInput({ active: true, introText: 'مقدمة', videoUrl: MP4_URL }).videoUrl).toBe(MP4_URL)
  })

  test('an inactive guide may be saved without a video', () => {
    const saved = validateStudentGuideVideoInput({ active: false, introText: 'مقدمة', videoUrl: null })
    expect(saved.active).toBe(false)
    expect(saved.videoUrl).toBeNull()
  })

  test('video URLs follow the same rule as announcements: direct files and known providers only', () => {
    expect(
      validateStudentGuideVideoInput({ active: true, videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }).videoUrl,
    ).toContain('youtube.com')
    expect(() => validateStudentGuideVideoInput({ active: true, videoUrl: 'http://example.com/video.mp4' })).toThrow()
    expect(() => validateStudentGuideVideoInput({ active: true, videoUrl: 'https://example.com/page' })).toThrow()
    expect(() => validateStudentGuideVideoInput({ active: true, videoUrl: 'https://example.com/video.avi' })).toThrow()
  })

  test('intro text is capped at 5000 chars and must be plain text', () => {
    expect(() => validateStudentGuideVideoInput({ introText: 'x'.repeat(5001) })).toThrow()
    expect(() => validateStudentGuideVideoInput({ introText: '<b>مقدمة</b>' })).toThrow()
    expect(validateStudentGuideVideoInput({ introText: 'مقدمة قصيرة' }).introText).toBe('مقدمة قصيرة')
  })

  test('partial updates keep the saved fields they do not touch', () => {
    const saved = validateStudentGuideVideoInput({ active: true, introText: 'قديمة' }, guide({ introText: 'قديمة' }))
    expect(saved.videoUrl).toBe(MP4_URL)
    const updated = validateStudentGuideVideoInput({ introText: 'جديدة' }, saved)
    expect(updated.videoUrl).toBe(MP4_URL)
    expect(updated.introText).toBe('جديدة')
    expect(updated.active).toBe(true)
  })

  test('stored rows with a broken video URL normalise to no video instead of breaking the read', () => {
    const parsed = parseStudentGuideVideoValue(
      JSON.stringify({ active: true, introText: 'مقدمة', videoUrl: 'https://example.com/page', updatedAt: '2026-11-29T10:00:00.000Z' }),
    )
    expect(parsed?.videoUrl).toBeNull()
    expect(parseStudentGuideVideoValue('not json')).toBeNull()
    expect(parseStudentGuideVideoValue('[]')).toBeNull()
  })
})

describe('student guide video visibility', () => {
  test('visible only with an active guide and a playable video', () => {
    expect(isStudentGuideVideoVisible(guide())).toBe(true)
    expect(isStudentGuideVideoVisible(guide({ active: false }))).toBe(false)
    expect(isStudentGuideVideoVisible(guide({ videoUrl: null }))).toBe(false)
    expect(isStudentGuideVideoVisible(guide({ videoUrl: 'https://example.com/page' }))).toBe(false)
    expect(isStudentGuideVideoVisible(null)).toBe(false)
  })

  test('the player descriptor for a direct mp4 is a file descriptor', () => {
    expect(guideVideoDescriptor(MP4_URL)).toEqual({ kind: 'file', url: MP4_URL })
    expect(guideVideoDescriptor(null)).toBeNull()
  })
})

describe('student guide video identity', () => {
  test('tab value, label, program and default intro are the decided ones', () => {
    expect(STUDENT_GUIDE_VIDEO_TAB_VALUE).toBe('guide')
    expect(STUDENT_GUIDE_VIDEO_TAB_LABEL).toBe('شرح خطوات الدراسة واجتياز الامتحانات في المنصة')
    expect(STUDENT_GUIDE_VIDEO_PROGRAM_ID).toBe('cmuar5nte0034gm8hyfalpqrc')
    expect(DEFAULT_STUDENT_GUIDE_VIDEO_INTRO).toContain('خطوة بخطوة')
    expect(DEFAULT_STUDENT_GUIDE_VIDEO_INTRO).toContain('مدة الفيديو 11 دقيقة')
  })

  test('the dashboard renders the same tab label the core lib defines (no drift)', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'src/components/aact/DashboardView.tsx'), 'utf8')
    expect(source.includes(STUDENT_GUIDE_VIDEO_TAB_LABEL)).toBe(true)
    expect(source.includes(`value: '${STUDENT_GUIDE_VIDEO_TAB_VALUE}'`)).toBe(true)
  })
})
