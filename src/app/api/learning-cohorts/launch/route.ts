import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { captureEnrollmentSnapshot } from '@/lib/rules-snapshot'
import { ensureSemesterStates, getSemesterWindows } from '@/lib/semester-lifecycle'
import { readWaitingEligibility } from '@/lib/learning-waiting-registration'
import { launchErrors, usesProgressiveTeachingReadiness } from '@/lib/learning-launch-policy'
import { readTeachingReadiness } from '@/lib/learning-teaching-readiness'
import { notifyLearningStaff } from '@/lib/learning-notices'
import { ADMISSION_SUPERVISOR_PLAN_DERIVED, derivePlanSupervisorId } from '@/lib/admission-supervisor-linking'
import { isAactTestEmail } from '@/lib/prod-safety'
import { assertCohortCurriculumSourcesReadyAtLaunch, CurriculumPublicationError, readCohortCurriculumForLaunch } from '@/lib/cohort-curriculum-publication'
import { curriculumPublicationQaIdentity, isMatchingCurriculumQaDatabase } from '@/lib/cohort-curriculum-qa'

const schema=z.object({cohortId:z.string().trim().min(1).max(100),revision:z.number().int().positive(),curriculumVersionId:z.string().uuid().optional()}).strict()
class LaunchError extends Error {
  constructor(message:string,readonly status:number,readonly issues?:string[]){super(message)}
}
function fail(error:string,status:number,issues?:string[]){return NextResponse.json({error,...(issues?{issues}:{})},{status})}
export async function POST(req:NextRequest){
  try{
    const actor=await requireUser()
    if(actor.role!=='ADMIN')return fail('إطلاق الدفعة من صلاحية الإدارة',403)
    const parsed=schema.safeParse(await req.json().catch(()=>null))
    if(!parsed.success)return fail('بيانات غير صالحة',400)
    const {cohortId,revision,curriculumVersionId}=parsed.data
    const result=await db.$transaction(async tx=>{
      const cohort=await tx.learningCohort.findUnique({where:{id:cohortId},include:{
        plan:{include:{program:true,supervisor:{select:{role:true,status:true}}}},
        waitingRegistrations:{where:{activatedAt:null,releasedAt:null},orderBy:{admissionId:'asc'}},
        _count:{select:{members:{where:{releasedAt:null}}}},
      }})
      if(!cohort)throw new LaunchError('الدفعة غير موجودة',404)
      if(cohort.activatedAt){
        if(curriculumVersionId){
          const launchRecord=await tx.auditLog.findFirst({where:{action:'LEARNING_COHORT_ACTIVATED',entity:'LearningCohort',entityId:cohortId},
            orderBy:{createdAt:'desc'},select:{details:true}})
          let savedVersion:unknown
          try{savedVersion=JSON.parse(launchRecord?.details??'{}').curriculumVersionId}catch{/* no verified edition */}
          if(savedVersion!==curriculumVersionId)throw new LaunchError('أُطلقت الدفعة بإصدار مختلف أو بلا إصدار مثبت',409)
        }
        return {activatedAt:cohort.activatedAt,alreadyStarted:true,count:await tx.learningWaitingRegistration.count({where:{cohortId,activatedAt:{not:null}}})}
      }
      if(cohort.revision!==revision)throw new LaunchError('تغيرت الدفعة؛ حدّث الصفحة',409)
      const now=new Date()
      const {plan}=cohort
      const program=plan.program
      const rows=cohort.waitingRegistrations
      // The study-mode switch locks its admission before its cohort. Keep the
      // same order here so a valid switch cannot deadlock with launch.
      if(rows.length)await tx.$queryRaw`SELECT id FROM "AdmissionApplication"
        WHERE id IN (${Prisma.join(rows.map(row=>row.admissionId))}) ORDER BY id FOR UPDATE`
      await tx.$queryRaw`SELECT id FROM "LearningCohort" WHERE id = ${cohortId} FOR UPDATE`
      const admissions: { row: (typeof rows)[number]; app: NonNullable<Awaited<ReturnType<typeof readWaitingEligibility>>> }[] = []
      for(const row of rows){
        if(row.programId!==cohort.programId)throw new LaunchError('تسجيل من برنامج آخر',409)
        const app=await readWaitingEligibility(tx,row.admissionId,row.userId,row.programId)
        if(app && app.studyModeChoice !== 'AI_SELF_STUDY')admissions.push({row,app})
      }
      // Re-read the approved fingerprint in this same serializable transaction.
      // A changed/cancelled lecture or stale plan must not start any enrollment.
      const readiness=usesProgressiveTeachingReadiness(plan)?await readTeachingReadiness(tx,cohortId,now):null
      const issues=launchErrors(cohort,{revision:plan.revision,status:plan.status,deferredEnrollmentEnabled:plan.deferredEnrollmentEnabled,programActive:program.active,academicApproved:program.academicApproved&&program.academicReadinessStatus==='APPROVED',supervisorActive:plan.supervisor.role==='SUPERVISOR'&&plan.supervisor.status==='ACTIVE',teachingMode:plan.teachingMode,contentPolicy:plan.contentPolicy,firstTeachingApproved:readiness?.approved===true},admissions.length,rows.length,cohort._count.members,now)
      if(issues.length)throw new LaunchError('لم تكتمل شروط إطلاق الدراسة',409,issues)
      if(plan.teachingMode==='SELF_STUDY'&&admissions.some(a=>a.app.studyModeChoice==='HUMAN_LECTURER'))throw new LaunchError('لا يجوز إطلاق طلاب المسار البشري ضمن خطة تعليم ذاتي',409)
      const versionId=await readCohortCurriculumForLaunch(tx,{cohortId,planRevision:plan.revision,selectedVersionId:curriculumVersionId})
      if(versionId){
        const identity=curriculumPublicationQaIdentity()
        if(!identity||!await isMatchingCurriculumQaDatabase(tx,identity))throw new LaunchError('ربط إصدار المنهج غير متاح خارج المعاينة التجريبية المصرح بها',409)
        await assertCohortCurriculumSourcesReadyAtLaunch(tx,{cohortId,programId:cohort.programId,versionId,planRevision:plan.revision})
      }
      // The CAS and all enrollments, snapshots, deadlines and notifications
      // commit together or roll back together. Never mutate legacy enrollment dates.
      const claimed=await tx.learningCohort.updateMany({where:{id:cohortId,revision,activatedAt:null,status:'SCHEDULE_APPROVED'},data:{activatedAt:now,revision:{increment:1}}})
      if(claimed.count!==1)throw new LaunchError('تغيرت الدفعة',409)
      const units=await tx.unit.findMany({where:{programId:cohort.programId,...(versionId
        ? {OR:[{cohortCurriculumVersionId:null},{cohortCurriculumVersionId:versionId}]}
        : {cohortCurriculumVersionId:null})},select:{id:true,semester:true,order:true}})
      for(const {row,app} of admissions){
        // A recovered WAITING_HUMAN_COHORT enrollment is the same row returned
        // to waiting after a wrongful activation: reactivate it in place and
        // set academicStartedAt now (createdAt, the original registration
        // date, stays untouched for audit), so duration runs from launch.
        const prior=await tx.enrollment.findUnique({where:{userId_programId:{userId:row.userId,programId:row.programId}},select:{id:true,status:true,admissionId:true,academicStartedAt:true,renewedUntil:true,extensionDays:true,cohortCurriculumVersionId:true,completedUnits:true,examReadiness:true,finalScore:true,certificateNo:true}})
        if(prior&&prior.admissionId!==row.admissionId)throw new LaunchError('التسجيل غير مرتبط رسميًا بنفس طلب الالتحاق',409)
        if(prior&&(prior.academicStartedAt||prior.renewedUntil||prior.extensionDays>0||prior.cohortCurriculumVersionId))throw new LaunchError('يوجد تاريخ أكاديمي أو تمديد أو منهج سابق يمنع إطلاق الانتظار المسترد',409)
        if(prior&&prior.status!=='WAITING_HUMAN_COHORT')throw new LaunchError('يوجد تسجيل قائم لهذا الطالب في البرنامج',409)
        // seq2189: re-verify EVERY activity evidence under the launch locks
        // BEFORE any write for this student — reopen appeals, graduation,
        // certificates (by admissionId AND enrollmentId), attempts,
        // submissions, attendance, thesis, progress fields, decisions,
        // approvals, extensions and cohort memberships other than
        // the current cohort's own membership. Any evidence refuses the
        // whole launch; nothing is overwritten or rewound.
        const priorId=prior?.id??'__none__'
        const [priorStates,priorDecisions,priorApprovals,priorExtensions,
          unitAttempts,programAttempts,submissions,attendance,thesisSubmissions,
          certificates,reopenAppeals,graduationRequests,
          otherMemberships,currentMembership]=await Promise.all([
          prior?tx.enrollmentSemesterState.findMany({where:{enrollmentId:prior.id}}):Promise.resolve([]),
          prior?tx.semesterDecision.findMany({where:{enrollmentId:prior.id},select:{status:true}}):Promise.resolve([]),
          prior?tx.semesterResultApproval.count({where:{enrollmentId:prior.id}}):Promise.resolve(0),
          prior?tx.programExtensionRequest.count({where:{enrollmentId:prior.id}}):Promise.resolve(0),
          tx.examAttempt.count({where:{userId:row.userId,exam:{unit:{programId:row.programId}}}}),
          tx.programExamAttempt.count({where:{userId:row.userId,exam:{programId:row.programId}}}),
          tx.assignmentSubmission.count({where:{userId:row.userId,assignment:{programId:row.programId}}}),
          tx.lectureAttendance.count({where:{userId:row.userId,session:{series:{programId:row.programId}}}}),
          tx.thesisSubmission.count({where:{admissionId:row.admissionId}}),
          tx.certificate.count({where:{OR:[{admissionId:row.admissionId},{enrollmentId:priorId}]}}),
          prior?tx.reopenAppeal.count({where:{enrollmentId:prior.id}}):Promise.resolve(0),
          tx.graduationRequest.count({where:{OR:[{admissionId:row.admissionId},{enrollmentId:priorId}]}}),
          prior?tx.learningCohortMember.count({where:{enrollmentId:prior.id,NOT:{cohortId,releasedAt:null}}}):Promise.resolve(0),
          prior?tx.learningCohortMember.findFirst({where:{cohortId,enrollmentId:prior.id,releasedAt:null},select:{id:true}}):Promise.resolve(null),
        ])
        const activityIssues:string[]=[]
        if(unitAttempts>0)activityIssues.push('UNIT_EXAM_ATTEMPTS_EXIST')
        if(programAttempts>0)activityIssues.push('PROGRAM_EXAM_ATTEMPTS_EXIST')
        if(submissions>0)activityIssues.push('ASSIGNMENT_SUBMISSIONS_EXIST')
        if(attendance>0)activityIssues.push('LECTURE_ATTENDANCE_EXISTS')
        if(thesisSubmissions>0)activityIssues.push('THESIS_SUBMISSIONS_EXIST')
        if(certificates>0)activityIssues.push('CERTIFICATES_EXIST')
        if(reopenAppeals>0)activityIssues.push('REOPEN_APPEAL_EXISTS')
        if(graduationRequests>0)activityIssues.push('GRADUATION_DECISION_EXISTS')
        if(otherMemberships>0)activityIssues.push('PRIOR_COHORT_MEMBERSHIP_EXISTS')
        if(priorApprovals>0)activityIssues.push('SEMESTER_DECISION_EXISTS')
        if(priorExtensions>0)activityIssues.push('EXTENSION_DECISION_EXISTS')
        if(priorDecisions.some(d=>d.status!=='NONE'))activityIssues.push('NON_NONE_SEMESTER_DECISION_EXISTS')
        if(priorStates.some(st=>st.status==='CLOSED'||st.result!==null||st.approvedScore!==null||st.closedAt!==null
          ||(st.status!=='OPEN'&&st.status!=='SUSPENDED_WAITING')))activityIssues.push('SEMESTER_STATE_EFFECT_EXISTS')
        if(prior){
          let completed:unknown,readiness:unknown
          try{completed=JSON.parse(prior.completedUnits||'[]')}catch{completed=null}
          try{readiness=JSON.parse(prior.examReadiness||'[]')}catch{readiness=null}
          if(!Array.isArray(completed)||completed.length>0)activityIssues.push('COMPLETED_UNITS_EXIST')
          if(!Array.isArray(readiness)||readiness.length>0)activityIssues.push('EXAM_READINESS_MARKED')
          if(prior.finalScore!==null)activityIssues.push('FINAL_SCORE_EXISTS')
          if(prior.certificateNo)activityIssues.push('CERTIFICATE_EXISTS')
        }
        if(activityIssues.length)throw new LaunchError('يوجد أثر أكاديمي سابق يمنع إطلاق الانتظار',409,activityIssues)
        // seq2238: a partial WAITING row without the ORIGINAL ACTIVE
        // recovery audit (exact identity) is never launch-ready, whatever
        // its thesis deadline says; verified here before any write.
        let originalRecovery:any=null
        if(prior){
          const audits=await tx.auditLog.findMany({where:{action:'LEARNING_HUMAN_WAITING_RECOVERED',entity:'AdmissionApplication',entityId:row.admissionId},orderBy:[{createdAt:'asc'},{id:'asc'}],select:{details:true}})
          for(const audit of audits){
            let d:any
            try{d=JSON.parse(audit.details??'')}catch{continue}
            if(d?.previousEnrollmentStatus==='ACTIVE'){originalRecovery=d;break}
          }
          const identity=originalRecovery?.linkIdentity
          if(!originalRecovery||originalRecovery.admissionId!==row.admissionId||originalRecovery.enrollmentId!==prior.id
            ||identity?.admissionId!==row.admissionId||identity?.enrollmentId!==prior.id
            ||identity?.userId!==row.userId||identity?.programId!==row.programId)
            throw new LaunchError('تسجيل انتظار جزئي بلا تدقيق استرداد أصلي مطابق لا يُطلق',409,['PARTIAL_WAITING_WITHOUT_ORIGINAL_RECOVERY_AUDIT'])
        }
        // CAS: the recovered row must still be exactly the verified waiting
        // row at write time; count!==1 refuses instead of overwriting.
        let enrollment
        if(prior){
          const claimedEnrollment=await tx.enrollment.updateMany({where:{id:prior.id,status:'WAITING_HUMAN_COHORT',admissionId:row.admissionId,academicStartedAt:null,renewedUntil:null,extensionDays:0,cohortCurriculumVersionId:null},data:{status:'ACTIVE',studyMode:'HUMAN_LECTURER',admissionId:row.admissionId,cohortCurriculumVersionId:versionId,academicStartedAt:now,renewedUntil:null,extensionDays:0}})
          if(claimedEnrollment.count!==1)throw new LaunchError('تغير تسجيل الطالب أثناء الإطلاق',409)
          enrollment=await tx.enrollment.findUniqueOrThrow({where:{id:prior.id}})
          // Clock repair only: recompute EMPTY open/suspended windows from
          // the official launch (evidence already refused above).
          const windows=getSemesterWindows(now,program,units)
          for(const st of priorStates){
            const w=windows.find(win=>win.semester===st.semester)
            if(!w)continue
            const idx=windows.indexOf(w)
            await tx.enrollmentSemesterState.update({where:{id:st.id},data:{status:'OPEN',openedAt:w.startAt,submissionDeadline:w.endAt,nextSemesterStartsAt:windows[idx+1]?.startAt??null}})
          }
        }else{
          enrollment=await tx.enrollment.create({data:{userId:row.userId,programId:row.programId,admissionId:row.admissionId,status:'ACTIVE',studyMode:'HUMAN_LECTURER',cohortCurriculumVersionId:versionId,createdAt:now,academicStartedAt:now}})
        }
        if(!await captureEnrollmentSnapshot(tx,enrollment,'ENROLLMENT'))throw new Error('ENROLLMENT_RULES_SNAPSHOT_REQUIRED')
        const states=await ensureSemesterStates(tx,enrollment,program,{requireExactOpenWindows:true})
        if(states.length!==getSemesterWindows(now,program,units).length)throw new Error('ENROLLMENT_SEMESTER_STATES_REQUIRED')
        if(!currentMembership)await tx.learningCohortMember.create({data:{cohortId,enrollmentId:enrollment.id}})
        const reserved=await tx.learningWaitingRegistration.updateMany({where:{admissionId:row.admissionId,cohortId,activatedAt:null,releasedAt:null},data:{activatedAt:now}})
        if(reserved.count!==1)throw new LaunchError('تغير تسجيل الانتظار',409)
        // Thesis frame (seq2189): preserve the ORIGINAL approved policy.
        // An existing deadline keeps its duration, shifted only by the
        // actual waiting interval. A recovered row whose wrongful deadline
        // was cleared gets its original approved duration (previous
        // deadline minus approvedAt, from the recovery audit) running from
        // launch — never today's THESIS_MAX_MONTHS setting. An original
        // null stays null, and a read/parse failure is an explicit refusal,
        // never silently converted to null.
        let deadline:Date|null=null
        if(app.thesisDeadline){
          deadline=new Date(app.thesisDeadline.getTime()+Math.max(0,now.getTime()-row.reservedAt.getTime()))
        }else if(prior){
          // seq2210: read the ORIGINAL ACTIVE->WAITING recovery audit, never
          // a later partial-completion audit; missing/defective evidence is
          // an explicit refusal, and a missing audit never equals null.
          const original=originalRecovery
          if(!original)throw new LaunchError('تعذر إثبات مدة البحث الأصلية المعتمدة: لا تدقيق استرداد أصلي',409)
          if(!('previousThesisDeadline' in original)||!('originalApprovedAt' in original)||!('thesisDurationMs' in original))
            throw new LaunchError('تعذر إثبات مدة البحث الأصلية المعتمدة: دليل ناقص',409)
          const previous=original.previousThesisDeadline
          const originalApprovedAt=original.originalApprovedAt?new Date(original.originalApprovedAt):null
          if(previous===null){
            if(original.thesisDurationMs!==null)throw new LaunchError('تعذر إثبات مدة البحث الأصلية المعتمدة',409)
            deadline=null
          }else{
            const previousDate=new Date(previous)
            if(Number.isNaN(previousDate.getTime())||!originalApprovedAt||Number.isNaN(originalApprovedAt.getTime())
              ||previousDate.getTime()<=originalApprovedAt.getTime()
              ||original.thesisDurationMs!==previousDate.getTime()-originalApprovedAt.getTime())
              throw new LaunchError('تعذر إثبات مدة البحث الأصلية المعتمدة',409)
            deadline=new Date(now.getTime()+(previousDate.getTime()-originalApprovedAt.getTime()))
          }
        }
        // التعبئة التلقائية (إصلاح الجذر): عند التفعيل يُكتب مشرف الخطة
        // المعتمدة مشرفًا فرديًا للطالب، فقط إن لم يكن له مشرف مسمّى ولا
        // قرار إداري سابق؛ مشرف الدفعة لا يُكتب أبدًا.
        const planSupervisorId = (!app.supervisorId && !app.supervisorAt) ? await derivePlanSupervisorId(tx as any, row.programId) : null
        const nextStatus = app.supervisorId ? 'THESIS' : 'SUPERVISOR_ASSIGNED'
        let changed: { count: number }
        if (planSupervisorId) {
          // الكتابة مشروطة ببقاء الحقلين فارغين لحظة الكتابة نفسها؛
          // count صفر يعني سبقنا تعيين آخر فتُكتب الحالة وحدها دون
          // تعبئة ولا علامة. (المعاملة Serializable أيضًا، لكن الشرط
          // في where هو الضمان وإن اختلفت عزلة القراءة.)
          changed = await tx.admissionApplication.updateMany({ where: { id: app.id, status: 'AWAITING_TUITION', userId: row.userId, programId: row.programId, supervisorId: null, supervisorAt: null }, data: { status: nextStatus, thesisDeadline: deadline, supervisorId: planSupervisorId, supervisorAt: now, supervisionMode: 'HYBRID' } })
          if (changed.count === 1) {
            await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name, action: ADMISSION_SUPERVISOR_PLAN_DERIVED, entity: 'AdmissionApplication', entityId: app.id, details: JSON.stringify({ planSupervisorId, programId: row.programId, source: 'LAUNCH' }) } })
          } else {
            changed = await tx.admissionApplication.updateMany({ where: { id: app.id, status: 'AWAITING_TUITION', userId: row.userId, programId: row.programId }, data: { status: nextStatus, thesisDeadline: deadline } })
          }
        } else {
          changed = await tx.admissionApplication.updateMany({ where: { id: app.id, status: 'AWAITING_TUITION', userId: row.userId, programId: row.programId }, data: { status: nextStatus, thesisDeadline: deadline } })
        }
        if(changed.count!==1)throw new LaunchError('تغيرت حالة القبول',409)
        if(!isAactTestEmail(app.email))await tx.notification.create({data:{userId:row.userId,type:'ADMISSION',title:'بدأت الدراسة في دفعتك',body:'برنامج «'+program.titleAr+'» — تم تفعيل تسجيلك وتبدأ مدة الدراسة من اليوم.',link:'dashboard'}})
      }
      await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,action:'LEARNING_COHORT_ACTIVATED',entity:'LearningCohort',entityId:cohortId,details:JSON.stringify({activatedAt:now,students:rows.length,revision,...(versionId?{curriculumVersionId:versionId}:{})})}})
      await notifyLearningStaff(tx,plan.supervisorId,'بدأت الدراسة في الدفعة','برنامج «'+program.titleAr+'» — دفعة «'+cohort.title+'»؛ تم إنشاء التسجيلات الأكاديمية.')
      return {activatedAt:now,count:rows.length,alreadyStarted:false}
    },{isolationLevel:'Serializable',timeout:60000})
    return NextResponse.json(result)
  }catch(e){
    if(e instanceof LaunchError)return fail(e.message,e.status,e.issues)
    if(e instanceof CurriculumPublicationError)return fail(e.message,e.status)
    if(e instanceof Error&&e.message==='UNAUTHORIZED')return fail('غير مصرح',401)
    if(e instanceof Prisma.PrismaClientKnownRequestError&&(['P2002','P2034'].includes(e.code)
      || (e.code==='P2010'&&['40001','40P01'].includes(String(e.meta?.code)))))return fail('تعارض مع تعديل آخر؛ حدّث الصفحة',409)
    console.error('learning cohort launch',e)
    return fail('تعذر إطلاق الدفعة؛ لم يُعتمد أي تسجيل جزئي',500)
  }
}
