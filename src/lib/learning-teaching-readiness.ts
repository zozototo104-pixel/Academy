import {createHash} from 'node:crypto'
import {validateMeetingVideo} from '@/lib/admin-meetings'
import {lectureUsesZoom,lectureZoomConfigurationProblem,defenseZoomUrl,zoomMeetingSdkConfigured} from '@/lib/defense-zoom-sdk'
import type {Prisma} from '@prisma/client'
import {isLecturesEnabledForProgram} from '@/lib/lectures/config'

type Session={id:string;title:string;startsAt:Date;endsAt:Date;status:string;provider:string;deliveryMode:string;meetingUrl:string|null;meetingPasscode:string|null;lecturerId:string|null;updatedAt:Date;series:{id:string;active:boolean;programId:string;cohortId:string|null;supervisorId:string;updatedAt:Date;unitId:string|null;unit:{programId:string;semester:number}|null};lecturer:{id:string;role:string;status:string;name:string}|null}
type Staff={id:string;role:string;status:string;name:string}
export function liveTeachingLinkValid(provider:string,raw:string|null){
  if(provider==='ZOOM_EXTERNAL')return !lectureZoomConfigurationProblem(raw,null,provider)
  if(!raw||!validateMeetingVideo({provider,meetingUrl:raw}).ok)return false
  try{
    const u=new URL(raw)
    if(u.username||u.password)return false
    const path=u.pathname
    const host=u.hostname.toLowerCase()
    // A known provider cannot bypass its meeting-path checks via OTHER.
    if(provider==='OTHER'){
      if(host==='zoom.us'||host.endsWith('.zoom.us'))provider='ZOOM'
      else if(host==='meet.google.com')provider='MEET'
      else if(host==='teams.microsoft.com'||host==='teams.live.com'||host.endsWith('.teams.microsoft.com')||host.endsWith('.teams.live.com'))provider='TEAMS'
    }
    // Provider meeting paths, not public pricing, marketing or account pages.
    if(provider==='ZOOM')return !!defenseZoomUrl(raw)
    if(provider==='MEET')return /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/i.test(path)
    if(provider==='TEAMS')return /^\/(?:l\/meetup-join\/|meet\/|meetup-join\/)/.test(path)
    return provider==='OTHER'&&u.protocol==='https:'
  }catch{return false}
}
export function firstTeachingSessionErrors(session:Session|null,staff:Staff|null,cohort:{id:string;programId:string;scheduledStartAt:Date|null},now:Date,zoomAvailable=zoomMeetingSdkConfigured()){
  if(!session)return ['firstLectureMissing']
  const issues:string[]=[]
  if(!session.series.active||session.series.cohortId!==cohort.id||session.series.programId!==cohort.programId)issues.push('lectureScope')
  if(session.series.unitId && (session.series.unit?.programId !== cohort.programId || session.series.unit?.semester !== 1))issues.push('firstLectureSemester')
  if(!cohort.scheduledStartAt||session.startsAt<cohort.scheduledStartAt||session.endsAt<=now||session.endsAt<=session.startsAt||!['SCHEDULED','LIVE'].includes(session.status))issues.push('lectureTime')
  if(!staff||!['SUPERVISOR','ADMIN'].includes(staff.role)||staff.status!=='ACTIVE'||staff.id!==(session.lecturerId||session.series.supervisorId))issues.push('lecturerInactive')
  if(session.deliveryMode!=='EXTERNAL_LINK'||!liveTeachingLinkValid(session.provider,session.meetingUrl))issues.push('lectureLink')
  else if(lectureZoomConfigurationProblem(session.meetingUrl,session.meetingPasscode,session.provider)?.code==='ZOOM_PASSCODE_REQUIRED')issues.push('lecturePasscode')
  if(lectureUsesZoom(session.provider,session.meetingUrl) && !zoomAvailable)issues.push('lectureZoomUnavailable')
  return issues
}
export function teachingSessionFingerprint(session:Session,staff:Staff){
  // Never send/store the URL or passcode in audit or readiness payloads.
  return createHash('sha256').update(JSON.stringify([session.id,session.title,session.startsAt,session.endsAt,session.status,session.provider,session.deliveryMode,session.meetingUrl,session.meetingPasscode,session.updatedAt,session.series.id,session.series.active,session.series.programId,session.series.cohortId,session.series.updatedAt,staff.id,staff.status,staff.role])).digest('hex')
}
export async function readTeachingReadiness(tx:Prisma.TransactionClient,cohortId:string,now=new Date()){
  const cohort=await tx.learningCohort.findUnique({where:{id:cohortId},include:{teachingReadiness:true,plan:{include:{program:{select:{active:true,titleAr:true,academicApproved:true,academicReadinessStatus:true}},supervisor:{select:{role:true,status:true}}}},_count:{select:{waitingRegistrations:{where:{activatedAt:null}},members:{where:{releasedAt:null}}}}}})
  if(!cohort)return null
  const plan=cohort.plan
  const issues:string[]=[]
  if(cohort.status!=='SCHEDULE_APPROVED'||cohort.activatedAt||!cohort.scheduledStartAt||!cohort._count.waitingRegistrations||cohort._count.members)issues.push('cohortState')
  if(plan.status!=='APPROVED'||plan.revision!==cohort.planRevision||!plan.deferredEnrollmentEnabled||!plan.program.active||plan.supervisor.role!=='SUPERVISOR'||plan.supervisor.status!=='ACTIVE'||!['HUMAN_LED','HYBRID'].includes(plan.teachingMode)||plan.contentPolicy==='PRELOADED')issues.push('progressivePlan')
  if(!isLecturesEnabledForProgram(cohort.programId))issues.push('lecturesDisabled')
  const session=await tx.lectureSession.findFirst({where:{series:{cohortId,programId:cohort.programId,active:true},deliveryMode:'EXTERNAL_LINK',status:{in:['SCHEDULED','LIVE']},startsAt:{gte:cohort.scheduledStartAt??now},endsAt:{gt:now}},include:{series:{include:{unit:{select:{programId:true,semester:true}}}},lecturer:{select:{id:true,name:true,role:true,status:true}}},orderBy:[{startsAt:'asc'},{id:'asc'}]})
  const staff=session?(session.lecturerId?session.lecturer:await tx.user.findUnique({where:{id:session.series.supervisorId},select:{id:true,name:true,role:true,status:true}})):null
  issues.push(...firstTeachingSessionErrors(session,staff,cohort,now))
  const fingerprint=session&&staff?teachingSessionFingerprint(session,staff):null
  const saved=cohort.teachingReadiness
  const current=!!saved&&!!fingerprint&&!issues.length&&saved.cohortRevision===cohort.revision&&saved.planRevision===plan.revision&&saved.sessionId===session?.id&&saved.fingerprint===fingerprint&&saved.recommendedById===plan.supervisorId
  return {cohort,session,staff,fingerprint,issues,current,saved,approved:current&&!!saved?.approvedAt}
}
export function publicTeachingReadiness(r:NonNullable<Awaited<ReturnType<typeof readTeachingReadiness>>>){
  return {cohortId:r.cohort.id,cohortRevision:r.cohort.revision,planRevision:r.cohort.plan.revision,issues:r.issues,firstLecture:r.session?{id:r.session.id,title:r.session.title,startsAt:r.session.startsAt,endsAt:r.session.endsAt,provider:r.session.provider,lecturer:r.staff?.name??null}:null,status:r.approved?'APPROVED':r.current?'RECOMMENDED':r.saved?'STALE':'NOT_RECOMMENDED',revision:r.saved?.revision??0,note:r.saved?.note??'',recommendedAt:r.saved?.recommendedAt??null,approvedAt:r.approved?r.saved?.approvedAt:null,officialCurriculumApproved:r.cohort.plan.program.academicApproved&&r.cohort.plan.program.academicReadinessStatus==='APPROVED'}
}
