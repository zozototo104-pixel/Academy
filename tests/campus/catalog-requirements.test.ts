import { expect, test } from 'bun:test'
import { publicCampusStudyRequirements } from '@/lib/campus-catalog-requirements'

test('public doctoral requirements preserve official default and approved exceptions together', () => {
  const program = { slug:'doctoral-published', category:'DOCTORATE', admissionRules:null }
  expect(publicCampusStudyRequirements(program)).toEqual({
    minEducation:'BACHELOR', minAge:24, minYearsExperience:8,
    requireMasterForDoctorate:true, allowExperienceEquivalency:true,
  })
  expect(publicCampusStudyRequirements({...program,admissionRules:{minEducation:'MASTER',
    minAge:25,minYearsExperience:0,allowExperienceEquivalency:false,customRules:'raw note not copied'}})).toEqual({
    minEducation:'MASTER', minAge:25, minYearsExperience:0,
    requireMasterForDoctorate:true, allowExperienceEquivalency:false,
  })
})

test('public requirements omit unknown values and never decide an application', () => {
  const program = { slug:'visible-study', category:'DIPLOMA',
    admissionRules:'{"minEducation":"PRIVATE","minAge":-1,"minYearsExperience":2.5}' }
  expect(publicCampusStudyRequirements(program)).toEqual({
    requireMasterForDoctorate:false, allowExperienceEquivalency:false,
  })
  expect(publicCampusStudyRequirements({...program,category:'SERVICE'})).toBeNull()
  expect(publicCampusStudyRequirements({...program,category:'ACCREDITATION'})).toBeNull()
})
