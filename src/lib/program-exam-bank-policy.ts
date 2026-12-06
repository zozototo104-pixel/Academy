const supportedCognitiveSkills = new Set(['UNDERSTAND', 'APPLY', 'ANALYZE', 'EVALUATE'])

// A question can be valid in the bank or another assessment without meeting
// this program-exam assembly requirement. This is not overall eligibility.
export function programExamAllowsCognitiveSkill(skill: string | null | undefined) {
  return typeof skill === 'string' && supportedCognitiveSkills.has(skill)
}
