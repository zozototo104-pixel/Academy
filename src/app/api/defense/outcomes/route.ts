import { researchEnrollmentLinkConflict } from '@/lib/thesis-enrollment-link'
import { NextRequest, NextResponse } from 'next/server'
import type { DefenseOutcomeDecision } from '@prisma/client'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { cleanResearchText as clean, lockedResearch, ResearchError } from '@/lib/thesis-supervision'
import { approvedHumanOutcomeScore, canResolveOutcome, outcomeSessionInclude, pendingOutcomeLabels, outcomeLabels } from '@/lib/defense-outcomes'
import { archiveHash } from '@/lib/defense-archive'
import { createScheduledDefenseSession, defenseReportGeneration } from '@/lib/defense-sessions'
import { defenseModes, externalDefense, validCommitteeScore } from '@/lib/thesis-meeting'
import { defenseZoomUrl, parseDefenseZoomPasscode } from '@/lib/defense-zoom-sdk'
import { closeDefenseConnections } from '@/lib/defense-connection-evidence'
import { enqueueOutbox } from '@/lib/outbox'
import { registerGraduationRequest } from '@/lib/enrollment-completion'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control':'private, no-store' }
const reply = (body:unknown,status=200)=>NextResponse.json(body,{status,headers})
function fail(error:unknown) {
  if (error instanceof ResearchError) return reply({error:error.message},error.status)
  if (error instanceof Error && ['UNAUTHORIZED','FORBIDDEN'].includes(error.message)) return reply({error:'صلاحيات الإدارة مطلوبة'},403)
  console.error('defense outcome operation failed')
  return reply({error:'تعذر تنفيذ قرار المناقشة'},500)
}
export async function GET(req:NextRequest) {
  try {
    await requireAdmin()
    const sessionId=clean(req.nextUrl.searchParams.get('sessionId'))
    if (!sessionId || sessionId.length>120) throw new ResearchError('حدد المحاولة',400)
    return reply(await db.$transaction(async tx=>{
      const session=await tx.defenseSession.findUnique({where:{id:sessionId},include:outcomeSessionInclude})
      if (!session) throw new ResearchError('المحاولة غير موجودة',404)
      const thesis=await tx.thesisSubmission.findUniqueOrThrow({where:{id:session.thesisId},select:{
        id:true, status:true, passed:true,resultScore:true,fileVersion:true,planVersion:true,supervisorReadyVersion:true,extractionStatus:true,defenseStatus:true,
        defenseSessions:{orderBy:{attempt:'desc'},take:1,select:{id:true}}
      }})
      const decision=session.outcomeDecisions.find(row=>row.phase==='DECISION') || null
      const reopening=session.outcomeDecisions.find(row=>row.phase==='REOPEN') || null
      const effective=reopening||decision
      const resolution=session.outcomeDecisions.find(row=>row.phase==='RESOLUTION') || null
      const latest=thesis.defenseSessions[0]?.id===session.id
      const ready=thesis.status==='SUBMITTED' && thesis.extractionStatus==='READY' && thesis.supervisorReadyVersion===thesis.fileVersion && thesis.planVersion===session.planVersion
      let score:number|null=null
      try {score=approvedHumanOutcomeScore(session).score} catch {}
      return {sessionId,committeeRevision:session.committeeRevision,lifecycleRevision:session.lifecycleRevision,
        fileVersion:thesis.fileVersion,originalFileVersion:session.fileVersion,decision,reopening,resolution,approvedScore:score,
        canDecide:latest && !decision && thesis.status==='SCHEDULED' && thesis.defenseStatus==='COMPLETED' && score!=null,
        canReopen:latest && decision?.kind==='NOT_PASSED' && !reopening && !resolution && thesis.status==='RESULT_APPROVED' && thesis.passed===false && score!=null && thesis.resultScore===score,
        canConfirm:latest && !!effective && !resolution && ready && canResolveOutcome(effective.kind,'CONFIRM_CONDITIONAL',session.fileVersion,thesis.fileVersion),
        canReschedule:latest && !!effective && !resolution && ready && canResolveOutcome(effective.kind,'SCHEDULE_REDEFENSE',session.fileVersion,thesis.fileVersion)}
    },{isolationLevel:'RepeatableRead'}))
  } catch(error){return fail(error)}
}
export async function POST(req:NextRequest) {
  try {
    const actor=await requireAdmin()
    const limited=enforceApiRateLimit(req,'defense-outcomes',20,60000,actor.id)
    if(limited)return limited
    const body=await req.json().catch(()=>null)
    const sessionId=clean(body?.sessionId),requestId=clean(body?.requestId),action=clean(body?.action),kind=clean(body?.kind)
    const reason=clean(body?.reason),instructions=clean(body?.studentInstructions)
    const {committeeRevision,lifecycleRevision,fileVersion}=body||{}
    if(!sessionId||sessionId.length>120||!/^[a-zA-Z0-9_-]{16,100}$/.test(requestId)||
      !['DECIDE','REOPEN_FAILED','CONFIRM_CONDITIONAL','SCHEDULE_REDEFENSE'].includes(action)||
      ![committeeRevision,lifecycleRevision,fileVersion].every(n=>Number.isSafeInteger(n)&&n>=0)||
      reason.length<10||reason.length>2000||instructions.length<10||instructions.length>4000||body?.confirmed!==true)
      throw new ResearchError('حدد القرار والنسخة واكتب السبب الإداري وتعليمات الطالب في حقلين منفصلين',400)
    if(action==='DECIDE'&&!Object.hasOwn(pendingOutcomeLabels,kind))throw new ResearchError('اختر قراراً غير نهائي',400)
    if(action==='REOPEN_FAILED'&&!['REVISION_REQUIRED','REDEFENSE_REQUIRED'].includes(kind))throw new ResearchError('إعادة فتح عدم الاجتياز تكون للتعديلات وإعادة المناقشة أو إعادة المناقشة فقط',400)
    if(action==='CONFIRM_CONDITIONAL'&&!validCommitteeScore(body?.writtenScore))throw new ResearchError('درجة البحث المعدل من 0 إلى 100 مطلوبة',400)
    let date:Date|null=null,mode='',meetingUrl:string|null=null,location:string|null=null
    let zoomPasscode:string|null=null
    if(action==='SCHEDULE_REDEFENSE'){
      const raw=clean(body?.scheduledAt)
      date=new Date(raw);mode=clean(body?.mode)
      if(!/T.*(?:Z|[+-]\d\d:\d\d)$/.test(raw)||!Number.isFinite(date.getTime())||!Object.hasOwn(defenseModes,mode))
        throw new ResearchError('حدد موعداً صريح التوقيت وطريقة صالحة',400)
      const url=clean(body?.meetingUrl)
      if(url){try{const parsed=new URL(url);if(parsed.protocol!=='https:'||parsed.username||parsed.password||url.length>500)throw Error('invalid');meetingUrl=parsed.toString()}catch{throw new ResearchError('رابط HTTPS صالح مطلوب',400)}}
      location=clean(body?.location)||null
      if((externalDefense(mode)&&!meetingUrl)||(mode==='ONSITE'&&(!location||location.length>500)))throw new ResearchError('حدد رابط الاجتماع أو المكان',400)
      if(mode==='ZOOM'){
        if(!defenseZoomUrl(meetingUrl))throw new ResearchError('أدخل رابط Zoom صالحاً عبر HTTPS',400)
        try{zoomPasscode=parseDefenseZoomPasscode(body?.zoomPasscode)}catch{throw new ResearchError('رمز مرور Zoom غير صالح',400)}
      }
      if(mode==='ONSITE')meetingUrl=null;else location=null
    }
    const hash=archiveHash([action,kind,reason,instructions,committeeRevision,lifecycleRevision,fileVersion,body?.writtenScore??null,date?.toISOString()??null,mode,meetingUrl,location,...(zoomPasscode!==null?[{zoomPasscode}]:[])])
    const result=await db.$transaction(async tx=>{
      const anchor=await tx.defenseSession.findUnique({where:{id:sessionId},select:{thesisId:true}})
      if(!anchor)throw new ResearchError('المحاولة غير موجودة',404)
      const thesis=await lockedResearch(tx,anchor.thesisId)
      const session=await tx.defenseSession.findUniqueOrThrow({where:{id:sessionId},include:outcomeSessionInclude})
      const prior=session.outcomeDecisions.find(row=>row.requestId===requestId)
      if(prior){
        if(prior.actorId!==actor.id||prior.payloadHash!==hash)throw new ResearchError('معرف الطلب مستخدم لقرار مختلف',409)
        return {id:prior.id,newSessionId:prior.newSessionId,duplicate:true,graduation:prior.phase==='RESOLUTION'&&prior.kind==='PASSED'&&thesis.status==='RESULT_APPROVED'&&thesis.passed===true&&thesis.admissionId&&thesis.admission?.programId?{userId:thesis.userId,programId:thesis.admission.programId,admissionId:thesis.admissionId}:null}
      }
      const latest=await tx.defenseSession.findFirst({where:{thesisId:thesis.id},orderBy:{attempt:'desc'},select:{id:true}})
      if(latest?.id!==session.id||!session.admissionId||session.admissionId!==thesis.admissionId||
        thesis.admission?.userId!==thesis.userId||!thesis.admission.programId||session.planVersion!==thesis.planVersion||session.title!==thesis.title||
        fileVersion!==thesis.fileVersion||committeeRevision!==session.committeeRevision||lifecycleRevision!==session.lifecycleRevision)
        throw new ResearchError('تغيّرت المحاولة أو التسجيل أو النسخة',409)
      const enrollmentAnchor=await tx.enrollment.findUnique({where:{userId_programId:{userId:thesis.userId,programId:thesis.admission.programId}},select:{id:true}})
      if(!enrollmentAnchor)throw new ResearchError('التسجيل غير موجود',409)
      await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE id = ${enrollmentAnchor.id} FOR UPDATE`
      const enrollment=await tx.enrollment.findUnique({where:{id:enrollmentAnchor.id},select:{id:true,status:true,certificateNo:true,admissionId:true}})
      const registrations=await tx.admissionApplication.count({where:{userId:thesis.userId,programId:thesis.admission.programId,status:{not:'REJECTED'}}})
      if(!enrollment||enrollment.status!=='ACTIVE'||researchEnrollmentLinkConflict(enrollment,thesis.admissionId)||enrollment.certificateNo||registrations!==1||
        await tx.certificate.findFirst({where:{enrollmentId:enrollment.id},select:{id:true}}))
        throw new ResearchError('التسجيل غير نشط أو ملتبس أو صدرت شهادة له',409)
      const grad=await tx.graduationRequest.findUnique({where:{enrollmentId:enrollment.id},select:{status:true,certificateId:true}})
      if(grad&&(grad.status==='ISSUED'||grad.certificateId))throw new ResearchError('لا يمكن إعادة فتح نتيجة تخرج صدرت شهادتها',409)
      const approval=approvedHumanOutcomeScore(session)
      const first=session.outcomeDecisions.find(row=>row.phase==='DECISION')
      const reopened=session.outcomeDecisions.find(row=>row.phase==='REOPEN')
      const initial=reopened||first
      if(session.outcomeDecisions.some(row=>row.phase==='RESOLUTION')||(action!=='REOPEN_FAILED'&&(thesis.passed!=null||thesis.resultScore!=null)))
        throw new ResearchError('القرار محسوم أو توجد نتيجة سابقة؛ يلزم مراجعة مستقلة',409)
      const officialMinutes=session.attendanceEvents.find(event=>event.phase==='END')?.minutes
      if(!officialMinutes)throw new ResearchError('المحضر الرسمي مطلوب',409)
      const common={sessionId,requestId,payloadHash:hash,fileVersion,planVersion:thesis.planVersion,committeeRevision,lifecycleRevision,
        defenseScore:approval.score,evaluationApprovalId:approval.id,reason,studentInstructions:instructions,actorId:actor.id,actorName:actor.name||'الإدارة'}
      let row:DefenseOutcomeDecision,newSessionId:string|null=null
      let graduation:{userId:string;programId:string;admissionId:string}|null=null
      if(action==='DECIDE'||action==='REOPEN_FAILED'){
        const reopening=action==='REOPEN_FAILED'
        if(reopening ? (!first||first.kind!=='NOT_PASSED'||!!reopened||thesis.status!=='RESULT_APPROVED'||thesis.admission.status!=='RESULT_APPROVED'||thesis.passed!==false||thesis.resultScore!==approval.score||thesis.writtenScore!==first.writtenScore||!thesis.writtenScoreCommitteeRecorded||first.evaluationApprovalId!==approval.id||first.fileVersion!==thesis.fileVersion) : (!!initial||thesis.status!=='SCHEDULED'||thesis.admission.status!=='SCHEDULED'||thesis.writtenScore!=null||thesis.writtenScoreCommitteeRecorded))
          throw new ResearchError('لا يجوز إعادة فتح هذه النتيجة أو إنشاء قرار جديد لها',409)
        if(thesis.defenseStatus!=='COMPLETED'||
          session.fileVersion!==thesis.fileVersion||session.reportGeneration!==defenseReportGeneration(thesis)||
          session.scheduledAt.getTime()!==thesis.defenseDate?.getTime()||!thesis.defenseAttendance||thesis.defenseMinutes!==officialMinutes||
          thesis.aiScore!=null||thesis.aiRecommendation||thesis.defenseBreakdown!=null||
          thesis.recordingData||thesis.recordingStorageKey||thesis.recordingUrl||thesis.recordingSize||thesis.recordingDurationSec)
          throw new ResearchError('الجلسة ليست مطابقة أو تحتوي مواد تاريخية غير مؤرشفة؛ يلزم مراجعة مستقلة',409)
        row=await tx.defenseOutcomeDecision.create({data:{...common,phase:reopening?'REOPEN':'DECISION',kind,
          attendanceSnapshot:thesis.defenseAttendance,minutesSnapshot:officialMinutes}})
        const requiresFile=kind!=='REDEFENSE_REQUIRED'
        await closeDefenseConnections(tx,sessionId,'OUTCOME_REOPENED')
        await tx.defenseGuestInvite.updateMany({where:{sessionId,revokedAt:null},data:{revokedAt:new Date()}})
        await tx.thesisSubmission.update({where:{id:thesis.id},data:{
          status:requiresFile?'FINAL_NEEDS_REVISION':'SUBMITTED',reviewNote:instructions,
          ...(reopening?{passed:null,resultScore:null,writtenScore:null,writtenScoreCommitteeRecorded:false}:{}),
          ...(requiresFile?{revisionRequestedVersion:thesis.fileVersion,supervisorReadyVersion:null}:{}),
          defenseDate:null,defenseMeetingUrl:null,defenseLocation:null,defenseStatus:null,defenseCompletedAt:null,defenseAttendance:null,defenseMinutes:null,
        }})
        await tx.admissionApplication.update({where:{id:session.admissionId},data:{status:'THESIS'}})
      }else{
        if(!initial||initial.evaluationApprovalId!==approval.id||initial.defenseScore!==approval.score||
          initial.fileVersion!==session.fileVersion||initial.planVersion!==thesis.planVersion||
          thesis.status!=='SUBMITTED'||thesis.admission.status!=='THESIS'||!thesis.fileStorageKey||thesis.extractionStatus!=='READY'||
          thesis.supervisorReadyVersion!==thesis.fileVersion||thesis.defenseStatus||thesis.defenseDate||
          !canResolveOutcome(initial.kind,action,session.fileVersion,thesis.fileVersion))
          throw new ResearchError('يلزم إتمام الإجراء المطلوب واعتماد النسخة الصحيحة أولاً',409)
        if(thesis.fileVersion>session.fileVersion&&!await tx.thesisFileVersion.findUnique({where:{thesisId_version:{thesisId:thesis.id,version:session.fileVersion}},select:{id:true}}))
          throw new ResearchError('نسخة البحث الأصلية غير مؤرشفة؛ راجع الإدارة',409)
        if(await tx.thesisTopicRequest.findFirst({where:{admissionId:thesis.admissionId,userId:thesis.userId,changeFromThesisId:thesis.id,status:'PENDING'},select:{id:true}}))
          throw new ResearchError('يوجد طلب تغيير عنوان معلق',409)
        if(action==='CONFIRM_CONDITIONAL'){
          if(!initial.attendanceSnapshot||initial.minutesSnapshot!==officialMinutes||body?.committeeConfirmedRevision!==true)
            throw new ResearchError('أكد إقرار اللجنة للتعديلات والدرجة الكتابية للنسخة الجديدة',400)
          row=await tx.defenseOutcomeDecision.create({data:{...common,phase:'RESOLUTION',kind:'PASSED',writtenScore:body.writtenScore,
            attendanceSnapshot:initial.attendanceSnapshot,minutesSnapshot:officialMinutes}})
          await tx.thesisSubmission.update({where:{id:thesis.id},data:{status:'RESULT_APPROVED',defenseStatus:'COMPLETED',
            defenseCompletedAt:session.endedAt,defenseDate:session.scheduledAt,defenseAttendance:initial.attendanceSnapshot,defenseMinutes:officialMinutes,
            writtenScore:body.writtenScore,writtenScoreCommitteeRecorded:true,resultScore:approval.score,passed:true,reviewNote:instructions,reviewedAt:new Date()}})
          await tx.admissionApplication.update({where:{id:session.admissionId},data:{status:'RESULT_APPROVED'}})
          graduation={userId:thesis.userId,programId:thesis.admission.programId,admissionId:session.admissionId}
        }else{
          if(!date||date.getTime()<=Date.now())throw new ResearchError('الموعد الجديد يجب أن يكون في المستقبل',400)
          if(session.feeTransactionId){
            const fee=await tx.revenueShareTransaction.findUnique({where:{id:session.feeTransactionId},select:{type:true,defenseThesisId:true}})
            if(!fee||fee.type!=='COMMITTEE_FEE'||fee.defenseThesisId!==thesis.id)throw new ResearchError('راجع المستحق المالي الأصلي',409)
          }else if(session.agentMemberSnapshot||thesis.agentMember||await tx.revenueShareTransaction.findUnique({where:{defenseThesisId:thesis.id},select:{id:true}}))
            throw new ResearchError('ارتباط المستحق التاريخي يحتاج مراجعة مستقلة',409)
          const updated=await tx.thesisSubmission.update({where:{id:thesis.id},data:{status:'SCHEDULED',defenseDate:date,defenseMode:mode,defenseMeetingUrl:meetingUrl,
            defenseLocation:location,committee:null,reviewNote:instructions}})
          await tx.admissionApplication.update({where:{id:session.admissionId},data:{status:'SCHEDULED'}})
          const next=await createScheduledDefenseSession(tx,updated,actor.id,{feeTransactionId:session.feeTransactionId,agentMemberSnapshot:session.agentMemberSnapshot,zoomPasscode})
          newSessionId=next.id
          row=await tx.defenseOutcomeDecision.create({data:{...common,phase:'RESOLUTION',kind:'REDEFENSE_SCHEDULED',newSessionId}})
        }
      }
      // Never carry an earlier unissued graduation approval into a new decision.
      if(grad)await tx.graduationRequest.update({where:{enrollmentId:enrollment.id},data:{ready:false, ...(grad.status==='APPROVED'?{status:'PENDING',decidedAt:null,decidedById:null,decisionNote:null}:{})}})
      await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name||'الإدارة',action:'DEFENSE_OUTCOME_'+row.kind,entity:'DefenseSession',entityId:sessionId,
        details:JSON.stringify({decisionId:row.id,fileVersion,newSessionId,approvalId:approval.id})}})
      for(const recipientUserId of new Set([thesis.userId,...(thesis.admission.supervisorId?[thesis.admission.supervisorId]:[])])){
        const evt=await enqueueOutbox(tx,{key:'defense-outcome:'+sessionId+':'+requestId+':'+recipientUserId,kind:'DEFENSE',title:outcomeLabels[row.kind],
          body:recipientUserId===thesis.userId
            ? 'صدر قرار بشأن مناقشة بحثك. راجع تسجيلك الدراسي للاطلاع على القرار وتعليمات اللجنة والموعد النافذ إن وجد.'
            : 'حُدّث قرار مناقشة. راجع لوحة المناقشات وفق تعيينك وصلاحياتك الحالية.',
          recipientUserId,link:recipientUserId===thesis.userId?'/dashboard':'/supervisor'})
        if(!evt)throw Error('DEFENSE_OUTCOME_NOTICE_NOT_SAVED')
      }
      return {id:row.id,newSessionId,duplicate:false,graduation}
    })
    if(result.graduation)await registerGraduationRequest(result.graduation).catch(()=>console.error('defense outcome graduation refresh failed'))
    return reply({ok:true,id:result.id,newSessionId:result.newSessionId,duplicate:result.duplicate})
  }catch(error){return fail(error)}
}
