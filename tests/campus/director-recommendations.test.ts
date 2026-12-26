import {expect,test} from 'bun:test'
import {directorRecommendationConfig,directorRecommendationNotice} from '../../src/lib/campus-director-recommendations'

const preview={VERCEL_ENV:'preview',AACT_CAMPUS_DIRECTOR_QA:'true',
  AACT_CAMPUS_DIRECTOR_QA_REVIEWER_ID:'reviewer',AACT_CAMPUS_DIRECTOR_QA_APPROVER_ID:'approver'}
test('requires preview and two explicitly distinct people',()=>{
  expect(directorRecommendationConfig(preview)).toEqual({author:'reviewer',approver:'approver'})
  expect(directorRecommendationConfig({...preview,VERCEL_ENV:'production'})).toBeNull()
  expect(directorRecommendationConfig({...preview,AACT_CAMPUS_DIRECTOR_QA_APPROVER_ID:'reviewer'})).toBeNull()
  expect(directorRecommendationConfig({...preview,AACT_CAMPUS_DIRECTOR_QA_APPROVER_ID:'https://example.com'})).toBeNull()
})
test('notification contains only the safe internal destination and generic text',()=>{
  expect(directorRecommendationNotice('rec_one').link).toBe('/campus/director/recommendations/rec_one')
  expect(()=>directorRecommendationNotice('../outside')).toThrow()
})
