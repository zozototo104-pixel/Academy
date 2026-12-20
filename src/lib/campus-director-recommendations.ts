import {directorPreviewEnabled} from './campus-director-eligibility'

export const directorRecommendationId=/^[a-zA-Z0-9_-]{1,128}$/
export function directorRecommendationConfig(env:{
  [key:string]:string|undefined;
  VERCEL_ENV?:string; AACT_CAMPUS_DIRECTOR_QA?:string;
  AACT_CAMPUS_DIRECTOR_QA_REVIEWER_ID?:string; AACT_CAMPUS_DIRECTOR_QA_APPROVER_ID?:string;
}) {
  const author=env.AACT_CAMPUS_DIRECTOR_QA_REVIEWER_ID
  const approver=env.AACT_CAMPUS_DIRECTOR_QA_APPROVER_ID
  if(!directorPreviewEnabled(env)||!author||!approver||author===approver||
     !directorRecommendationId.test(author)||!directorRecommendationId.test(approver))return null
  return {author,approver}
}
export function directorRecommendationNotice(id:string) {
  if(!directorRecommendationId.test(id))throw Error('invalid internal recommendation id')
  return {type:'GENERAL',title:'توصية من مكتب الدكتور محمد',body:'توجد توصية بانتظار مراجعتك داخل الأكاديمية.',
    link:'/campus/director/recommendations/'+id}
}
