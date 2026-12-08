import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import {
  HUMAN_WAIT_INLINE_NOTICE,
  STUDENT_STUDY_MODES,
  isAiSelfStudyAdmission,
  isHumanLecturerAdmission,
  parseStudentStudyMode,
  studyModeLabelAr,
} from '../../src/lib/study-mode-choice'

const root = process.cwd()

describe('student study mode policy & UI contracts', () => {
  test('parseStudentStudyMode accepts ONLY the 2 student modes and rejects HYBRID / unknown values', () => {
    expect(parseStudentStudyMode('AI_SELF_STUDY')).toBe('AI_SELF_STUDY')
    expect(parseStudentStudyMode('HUMAN_LECTURER')).toBe('HUMAN_LECTURER')
    expect(parseStudentStudyMode('HYBRID')).toBeNull()
    expect(parseStudentStudyMode('SELF_STUDY')).toBeNull()
    expect(parseStudentStudyMode('HUMAN_LED')).toBeNull()
    expect(parseStudentStudyMode('')).toBeNull()
    expect(parseStudentStudyMode(null)).toBeNull()
  })

  test('isHumanLecturerAdmission & isAiSelfStudyAdmission preserve legacy null rows accurately', () => {
    expect(isHumanLecturerAdmission({ studyModeChoice: 'HUMAN_LECTURER', programId: 'p1', deferredStudyProgramId: null })).toBe(true)
    expect(isHumanLecturerAdmission({ studyModeChoice: 'AI_SELF_STUDY', programId: 'p1', deferredStudyProgramId: 'p1' })).toBe(false)
    expect(isHumanLecturerAdmission({ studyModeChoice: null, programId: 'p1', deferredStudyProgramId: 'p1' })).toBe(true)
    expect(isHumanLecturerAdmission({ studyModeChoice: null, programId: 'p1', deferredStudyProgramId: null })).toBe(false)

    expect(isAiSelfStudyAdmission({ studyModeChoice: 'AI_SELF_STUDY', programId: 'p1', deferredStudyProgramId: null })).toBe(true)
    expect(isAiSelfStudyAdmission({ studyModeChoice: 'HUMAN_LECTURER', programId: 'p1', deferredStudyProgramId: 'p1' })).toBe(false)
    expect(isAiSelfStudyAdmission({ studyModeChoice: null, programId: 'p1', deferredStudyProgramId: null })).toBe(true)
    expect(isAiSelfStudyAdmission({ studyModeChoice: null, programId: 'p1', deferredStudyProgramId: 'p1' })).toBe(false)
  })

  test('Arabic labels and Revised Section 9 inline notice match owner-mandated copy', () => {
    expect(studyModeLabelAr(STUDENT_STUDY_MODES.AI_SELF_STUDY)).toBe('الدراسة بالذكاء الاصطناعي')
    expect(studyModeLabelAr(STUDENT_STUDY_MODES.HUMAN_LECTURER)).toBe('الدراسة بمحاضر بشري')
    expect(HUMAN_WAIT_INLINE_NOTICE.title).toBe('الدراسة البشرية بانتظار التجهيز')
    expect(HUMAN_WAIT_INLINE_NOTICE.body).toContain('الدراسة بمحاضر بشري تتطلب انتظار تجهيز البرنامج واكتمال العدد المطلوب لبدء الدراسة')
    expect(HUMAN_WAIT_INLINE_NOTICE.body).toContain('بنفس الرسوم الدراسية')
  })

  test('ApplyView shows only 2 study modes on study programs (never services), instant inline notice, and tracking refund parity', () => {
    const src = readFileSync(join(root, 'src/components/aact/ApplyView.tsx'), 'utf8')
    expect(src).toContain('!isServiceRequest && selectedProgram')
    expect(src).toContain('data-testid="study-mode-selector"')
    expect(src).toContain('الدراسة بالذكاء الاصطناعي')
    expect(src).toContain('الدراسة بمحاضر بشري')
    expect(src).toContain('data-testid="human-track-wait-notice"')
    expect(src).toContain('HUMAN_WAIT_INLINE_NOTICE.title')
    expect(src).toContain('HUMAN_WAIT_INLINE_NOTICE.body')
    expect(src).toContain('اختيار الدراسة بالذكاء الاصطناعي')
    expect(src).toContain('app.hasPaidRefund === true')
    expect(src).toContain('/api/my/study-mode-switch')
    expect(src).not.toContain('window.confirm(')
    expect(src).not.toContain('window.prompt(')
  })

  test('AdminQualityTab separates AI and Human tracks into 2 dedicated tabs (not stacked vertically)', () => {
    const parentSrc = readFileSync(join(root, 'src/components/aact/AdminQualityTab.tsx'), 'utf8')
    expect(parentSrc).toContain('AdminQualityTrackReadinessTabs')
    const src = readFileSync(join(root, 'src/components/aact/AdminQualityTrackReadinessTabs.tsx'), 'utf8')
    expect(src).toContain('id="quality-track-tab-ai"')
    expect(src).toContain('id="quality-track-tab-human"')
    expect(src).toContain('التسجيل بالذكاء الاصطناعي')
    expect(src).toContain('التسجيل بمحاضر بشري')
    expect(src).toContain("readinessTrackTab === 'ai' ? (")
    expect(src).toContain('id="quality-track-panel-ai"')
    expect(src).toContain('id="quality-track-panel-human"')
    expect(src).toContain("tab: 'learning-plans'")
  })
})
