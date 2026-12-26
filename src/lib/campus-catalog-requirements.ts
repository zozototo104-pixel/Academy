import { resolveRules } from '@/lib/admission-ai'
import { parseAdmissionRules } from '@/lib/admission-required-documents'
import { getServiceFlow } from '@/lib/service-flows'

const LEVELS = ['NONE', 'HIGH_SCHOOL', 'BACHELOR', 'MASTER'] as const

/**
 * The same structured requirements shown on the public programme page.
 * It does not read an account or rule on an applicant's eligibility.
 * Unstructured instructions, staff notes and private document contents are never copied.
 */
export function publicCampusStudyRequirements(program: { slug: string; category: string; admissionRules: unknown }) {
  if (['SERVICE', 'ACCREDITATION'].includes(program.category) || getServiceFlow(program.slug)?.isStudyProgram === false) return null
  const rules = resolveRules(program.category, parseAdmissionRules(program.admissionRules), true)
  const education = LEVELS.find(level => level === rules.minEducation)
  const minAge = safeNonnegative(rules.minAge)
  const minYearsExperience = safeNonnegative(rules.minYearsExperience)
  return {
    ...(education ? { minEducation: education } : {}),
    ...(minAge === undefined ? {} : { minAge }),
    ...(minYearsExperience === undefined ? {} : { minYearsExperience }),
    requireMasterForDoctorate: rules.requireMasterForDoctorate === true,
    allowExperienceEquivalency: rules.allowExperienceEquivalency === true,
  }
}

function safeNonnegative(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}
