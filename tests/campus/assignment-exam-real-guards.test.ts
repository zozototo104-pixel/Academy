import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(path, 'utf8')

describe('Assignment & Exam real-persistence guard regressions', () => {
  test('StudyWorkspace unlocks the form on explicit non-409 4xx validation rejections while keeping uncertain mode on lost response/5xx/409', () => {
    const src = read('src/components/campus/StudyWorkspace.tsx')
    expect(src).toContain('if(res.status>=400&&res.status<500&&res.status!==409)posted=false;')
    expect(src).toContain('await res.json().catch(()=>({}))')
    expect(src).toContain('file?"جارٍ رفع الملف والتسليم…":"جارٍ التحقق…"')
  })

  test('POST /api/assignments explicitly rejects named 0-byte files with HTTP 400 instead of silently ignoring them', () => {
    const src = read('src/app/api/assignments/route.ts')
    expect(src).toContain('if (file instanceof File && file.name && file.size === 0)')
    expect(src).toContain("return NextResponse.json({ error: 'الملف المرفق فارغ؛ اختر ملفًا صالحًا قبل التسليم.' }, { status: 400 })")
  })

  test('POST /api/exam/submit distinguishes already-submitted and expired prior attempts by owned attemptId with explicit 409 codes handled by ExamView', () => {
    const submitSrc = read('src/app/api/exam/submit/route.ts')
    expect(submitSrc).toContain("where: { id: parsedPayload.attemptId, userId: user.id, examId }")
    expect(submitSrc).toContain("code: 'ATTEMPT_SUBMITTED'")
    expect(submitSrc).toContain("code: 'UNIT_EXAM_EXPIRED'")
    expect(submitSrc).toContain("code: 'ATTEMPT_ALREADY_CLAIMED'")

    const viewSrc = read('src/components/aact/ExamView.tsx')
    expect(viewSrc).toContain("'ATTEMPT_SUBMITTED'")
    expect(viewSrc).toContain("'UNIT_EXAM_EXPIRED'")
    expect(viewSrc).toContain("'ATTEMPT_ALREADY_CLAIMED'")
  })
})
