import { parseStudentStudyMode } from '../study-mode-choice'

// Legacy enrollments without an explicit mode retain their existing access.
// Published recordings and historical attendance have separate permissions.
export function allowsLiveLectures(enrollment: { studyMode?: string | null }) {
  return parseStudentStudyMode(enrollment.studyMode) !== 'AI_SELF_STUDY'
}
