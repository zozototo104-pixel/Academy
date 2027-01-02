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

export const directorRecommendationFollowupMs=24*60*60_000

/** Only visited appointments admit a follow-up; no room access is extended. */
export function canFileDirectorRecommendation(visit:{
  state:string; startsAt:Date; endsAt:Date; enteredAt:Date|null; closedAt:Date|null;
},now:Date) {
  const entered=visit.enteredAt?.getTime()
  const time=now.getTime(),start=visit.startsAt.getTime(),end=visit.endsAt.getTime()
  if(entered==null||![time,start,end,entered].every(Number.isFinite)||entered<start||entered>=end||entered>time)return false
  if(visit.state==='IN_SESSION'){
    return !visit.closedAt&&time<end+directorRecommendationFollowupMs
  }
  if(visit.state!=='ENDED'||!visit.closedAt)return false
  const closed=visit.closedAt.getTime()
  if(!Number.isFinite(closed)||closed<entered||closed>time)return false
  return time<Math.min(closed,end)+directorRecommendationFollowupMs
}
