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
import { readWaitingActivationActivity, readOriginalWaitingRecovery, recoveredThesisDeadline, RecoveredWaitingActivationError } from '@/lib/recovered-waiting-activation'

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
        await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE "userId" = ${row.userId} AND "programId" = ${row.programId} FOR UPDATE`
        const prior=await tx.enrollment.findUnique({where:{userId_programId:{userId:row.userId,programId:row.programId}},select:{id:true,status:true,admissionId:true,academicStartedAt:true,renewedUntil:true,extensionDays:true,cohortCurriculumVersionId:true,completedUnits:true,examReadiness:true,finalScore:true,certificateNo:true}})
        if(prior&&prior.admissionId!==row.admissionId)throw new LaunchError('التسجيل غير مرتبط رسميًا بنفس طلب الالتحاق',409)
        if(prior&&(prior.academicStartedAt||prior.renewedUntil||prior.extensionDays>0||prior.cohortCurriculumVersionId))throw new LaunchError('يوجد تاريخ أكاديمي أو تمديد أو منهج سابق يمنع إطلاق الانتظار المسترد',409)
        if(prior&&prior.status!=='WAITING_HUMAN_COHORT')throw new LaunchError('يوجد تسجيل قائم لهذا الطالب في البرنامج',409)
        // The same locked academic-activity and original audit guard is
        // shared by first cohort launch and same-row free AI activation.
        const {priorStates,currentMembership,issues:activityIssues}=await readWaitingActivationActivity(tx,row,prior,cohortId)
        if(activityIssues.length)throw new LaunchError('يوجد أثر أكاديمي سابق يمنع إطلاق الانتظار',409,activityIssues)
        let originalRecovery:Record<string,unknown>|null=null
        if(prior){
          try{originalRecovery=await readOriginalWaitingRecovery(tx,{userId:row.userId,programId:row.programId,admissionId:row.admissionId,enrollmentId:prior.id})}
          catch(error){if(error instanceof RecoveredWaitingActivationError)throw new LaunchError('تسجيل انتظار جزئي بلا تدقيق استرداد أصلي مطابق لا يُطلق',409,error.issues);throw error}
        }
        // Validate audit-derived dates before claiming the individual row.
        let recoveredDeadline:Date|null=null
        if(originalRecovery){
          try{recoveredDeadline=recoveredThesisDeadline(originalRecovery,now)}
          catch(error){if(error instanceof RecoveredWaitingActivationError)throw new LaunchError('تعذر إثبات مدة البحث الأصلية المعتمدة',409,error.issues);throw error}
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
        const deadline=prior ? recoveredDeadline : app.thesisDeadline
          ? new Date(app.thesisDeadline.getTime()+Math.max(0,now.getTime()-row.reservedAt.getTime())) : null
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
