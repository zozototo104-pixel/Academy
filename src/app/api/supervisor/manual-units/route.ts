import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import type { Prisma } from '@prisma/client'
import { requireSupervisor, type SupervisorActor } from '@/lib/supervisor-scope'
import { manualUnitPackage, manualUnitProgramScope, manualUnitInclude, manualUnitView, unitPackageRevision, manualExamData, sameExamQuestions, safeArray, type ManualUnitRow } from '@/lib/manual-unit-package'
import { notifyProgramNeedsQualityApproval } from '@/lib/notify'
import { canPublishUnitExamFromQuestions } from '@/lib/unit-exam-policy'

export const runtime='nodejs'
export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store'}
class UnitError extends Error { constructor(message:string,readonly status=409){super(message)} }
const fail=(message:string,status:number)=>NextResponse.json({error:message},{status,headers})
function handle(error:unknown){
  if(error instanceof UnitError)return fail(error.message,error.status)
  const e=error as {message?:string;code?:string;meta?:{code?:string}}
  if(e?.message==='UNAUTHORIZED')return fail('صلاحيات الإشراف أو الإدارة مطلوبة',403)
  if(e?.code==='P2034'||e?.code==='P2002'||e?.code==='P2025'||(e?.code==='P2010'&&['40001','40P01'].includes(String(e.meta?.code))))return fail('تغيّر المحتوى أثناء العمل؛ حدّث الوحدة وأعد المراجعة.',409)
  console.error('manual unit package error',error)
  return fail('تعذر تنفيذ إجراء الوحدة',500)
}
async function scopedProgram(tx:Prisma.TransactionClient,actor:SupervisorActor,id:string){
  const program=await tx.program.findFirst({where:{id,...manualUnitProgramScope(actor)},select:{id:true,titleAr:true,semestersCount:true,learningPlan:{select:{progressiveMaterialsEnabled:true}}}})
  if(!program)throw new UnitError('البرنامج خارج نطاق تكليفك على مستوى البرنامج',403)
  return program
}
async function lockProgram(tx:Prisma.TransactionClient,actor:SupervisorActor,id:string){
  await scopedProgram(tx,actor,id)
  await tx.$queryRaw`SELECT "id" FROM "Program" WHERE "id" = ${id} FOR UPDATE`
  return scopedProgram(tx,actor,id)
}
async function lockUnit(tx:Prisma.TransactionClient,programId:string,id:string,revision:string){
  await tx.$queryRaw`SELECT "id" FROM "Unit" WHERE "id" = ${id} AND "programId" = ${programId} FOR UPDATE`
  await tx.$queryRaw`SELECT "id" FROM "Exam" WHERE "unitId" = ${id} FOR UPDATE`
  const unit=await tx.unit.findFirst({where:{id,programId},include:manualUnitInclude})
  if(!unit)throw new UnitError('الوحدة غير موجودة ضمن البرنامج',404)
  if(unitPackageRevision(unit)!==revision)throw new UnitError('تغيّرت نسخة الوحدة أو امتحانها؛ أعد تحميلها ومراجعتها.')
  const [jobs,bankJobs,intents,drafts]=await Promise.all([
    tx.unitGenerationJob.count({where:{unitId:id,status:{in:['QUEUED','RUNNING','PAUSED']}}}),
    tx.questionBankGenerationJob.count({where:{programId,unitId:id,status:{in:['QUEUED','RUNNING','PAUSED']}}}),
    tx.unitRegenerationIntent.count({where:{unitId:id,status:'PENDING'}}),
    tx.unitRegenerationDraft.count({where:{unitId:id,status:'PENDING'}}),
  ])
  if(jobs||bankJobs||intents||drafts)throw new UnitError('يوجد عمل توليد أو إصلاح قيد التنفيذ؛ أنهه أو ألغِه من الإدارة أولًا.')
  return unit
}
async function academicHistory(tx:Prisma.TransactionClient,programId:string,semester:number,unit?:ManualUnitRow){
  const enrollments=await tx.enrollment.findMany({where:{programId},select:{id:true,status:true,certificateNo:true,completedUnits:true}})
  const frozen=enrollments.some(e=>e.certificateNo||e.status==='CERTIFIED'||e.status==='COMPLETED')
  const ids=enrollments.map(e=>e.id)
  const approved=ids.length?await tx.semesterResultApproval.count({where:{enrollmentId:{in:ids},semester,status:'APPROVED'}}):0
  const completed=unit?enrollments.some(e=>safeArray(e.completedUnits).includes(unit.id)):false
  return {frozen:frozen||approved>0,completed}
}
async function notifyAndAudit(tx:Prisma.TransactionClient,actor:SupervisorActor,programId:string,id:string,action:string,details:unknown){
  await tx.program.update({where:{id:programId},data:{academicReadinessStatus:'READY_FOR_REVIEW',academicApproved:false,academicApprovedAt:null,academicApprovedById:null}})
  await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,entity:'Unit',entityId:id,action,details:JSON.stringify(details)}})
}
export async function GET(req:NextRequest){
  try{
    const actor=await requireSupervisor()
    const programId=req.nextUrl.searchParams.get('programId')||''
    if(!programId){
      const programs=await db.program.findMany({where:manualUnitProgramScope(actor),select:{id:true,titleAr:true},orderBy:{titleAr:'asc'}})
      return NextResponse.json({programs},{headers})
    }
    const program=await scopedProgram(db,actor,programId)
    const units=await db.unit.findMany({where:{programId},include:manualUnitInclude,orderBy:[{semester:'asc'},{order:'asc'},{id:'asc'}]})
    const books=await db.book.findMany({where:{programId},select:{id:true,title:true,semester:true},orderBy:{title:'asc'}})
    return NextResponse.json({program,units:units.map(manualUnitView),books},{headers})
  }catch(e){return handle(e)}
}
export async function POST(req:NextRequest){
  try{
    const actor=await requireSupervisor()
    const parsed=manualUnitPackage.safeParse(await req.json().catch(()=>null))
    if(!parsed.success)return fail(parsed.error.issues[0]?.message||'بيانات الوحدة غير مكتملة',400)
    const p=parsed.data
    const result=await db.$transaction(async tx=>{
      const program=await lockProgram(tx,actor,p.programId)
      if(p.semester>(program.semestersCount||2))throw new UnitError('الفصل خارج الفصول المعتمدة للبرنامج',400)
      const previous=p.unitId?await lockUnit(tx,p.programId,p.unitId,p.expectedRevision!):null
      const sourceBookId=p.sourceBookId??null
      if(previous&&previous.sourceBookId!==sourceBookId)throw new UnitError('لا يمكن تغيير مصدر وحدة قائمة بهذه العملية؛ راجع الإدارة لإعادة الربط.')
      if(previous&&previous.semester!==p.semester)throw new UnitError('لا يمكن نقل وحدة قائمة إلى فصل آخر بهذه العملية.')
      if(program.learningPlan?.progressiveMaterialsEnabled&&!sourceBookId)throw new UnitError('اختر كتابًا مقررًا لهذه الوحدة حتى يبقى عزل المواد صحيحًا.',400)
      if(sourceBookId&&!await tx.book.findFirst({where:{id:sourceBookId,programId:p.programId,OR:[{semester:null},{semester:p.semester}]},select:{id:true}}))throw new UnitError('الكتاب ليس من مصادر هذا الفصل',400)
      const history=await academicHistory(tx,p.programId,p.semester,previous??undefined)
      const examUnchanged=previous?sameExamQuestions(previous,p):false
      const attempts=previous?.exam?._count.attempts||0
      if(history.frozen)throw new UnitError('توجد نتائج أكاديمية معتمدة لهذا الفصل أو خريجون؛ يلزم إصدار منهج جديد لحفظ النتائج.')
      if(previous?.exam&&(attempts||history.completed)&&!examUnchanged)throw new UnitError('توجد محاولات أو تقدم محفوظ؛ لا يجوز استبدال أسئلة الامتحان أو حد النجاح.')
      if(previous?.exam&&await tx.examAttempt.count({where:{examId:previous.exam.id,status:{in:['STARTED','SUBMITTED','NEEDS_REVIEW']}}}))throw new UnitError('توجد محاولة جارية أو قيد التصحيح؛ لا يمكن تعديل الوحدة الآن.')
      if(previous?.exam&&await tx.examDraft.count({where:{examId:previous.exam.id,examType:'UNIT'}}))throw new UnitError('توجد إجابات اختبار محفوظة؛ راجع الإدارة قبل تعديل الوحدة.')
      if(previous?.exam?.status==='READY'&&previous.exam.passScore!==p.exam.passScore)throw new UnitError('حد النجاح المنشور لا يجوز تغييره؛ راجع قواعد التقييم الحالية.')
      if(!canPublishUnitExamFromQuestions(p.exam.questions))throw new UnitError('الامتحان يحتوي سؤالًا يحتاج مراجعة.',400)

      // Keep genuine references from the existing generated guide when its
      // content is unchanged. Never manufacture source IDs for human writing.
      const priorGuide=previous?.studyGuides.find(g=>g.status!=='ARCHIVED')
      const refs=[...new Set(p.guide.sourceKnowledgeIds)]
      if(refs.length){
        const items=await tx.bookKnowledgeItem.findMany({where:{id:{in:refs},programId:p.programId,...(sourceBookId?{bookId:sourceBookId}:{})},select:{id:true,bookId:true,chunkId:true,pageStart:true,pageEnd:true}})
        const chunks=await tx.bookChunk.findMany({where:{id:{in:items.flatMap(i=>i.chunkId?[i.chunkId]:[])},programId:p.programId,status:'ANALYZED'},select:{id:true,bookId:true,pageStart:true,pageEnd:true}})
        const byId=new Map(chunks.map(c=>[c.id,c]))
        if(items.length!==refs.length||items.some(i=>{const c=i.chunkId?byId.get(i.chunkId):null;return !c||!i.bookId||c.bookId!==i.bookId||i.pageStart==null||i.pageEnd==null||i.pageStart<c.pageStart||i.pageEnd>c.pageEnd||i.pageStart>i.pageEnd}))throw new UnitError('تتضمن مراجع الدليل مصادر غير صالحة لهذا البرنامج.',400)
      }
      const oldContent=previous?safeArray(previous.content):[]
      const mergedContent=p.content.map((section,i)=>{
        const old=oldContent[i] as {heading?:string;body?:string;pageRefs?:string[];sourceKnowledgeIds?:string[];sourceChunkIndexes?:number[]}|undefined
        if(old?.heading===section.heading&&old.body===section.body&&JSON.stringify(old.pageRefs??[])===JSON.stringify(section.pageRefs??[]))return old
        return {...section,pageRefs:section.pageRefs??[],sourceKnowledgeIds:[],sourceChunkIndexes:[]}
      })
      const data={title:p.title,summary:p.summary,objectives:JSON.stringify(p.objectives),content:JSON.stringify(mergedContent),status:'APPROVED'}
      const unit=previous?await tx.unit.update({where:{id:previous.id},data:{...data,generationVersion:{increment:1}}}):
        await tx.unit.create({data:{programId:p.programId,semester:p.semester,sourceBookId,order:((await tx.unit.aggregate({where:{programId:p.programId},_max:{order:true}}))._max.order??0)+1,...data,generationVersion:1}})
      // A complete human-authored guide uses the existing guide model and
      // is left for the existing administration publication/source review.
      const guideData={programId:p.programId,unitId:unit.id,semester:p.semester,title:p.guide.title,overview:p.guide.overview,objectives:JSON.stringify(p.guide.objectives),keyTerms:JSON.stringify(p.guide.keyTerms),sections:JSON.stringify(p.guide.sections),activities:JSON.stringify(p.guide.activities),discussionQuestions:JSON.stringify(p.guide.discussionQuestions),sourceKnowledgeIds:JSON.stringify(refs),status:'DRAFT',generatedBy:'MANUAL_UNIT'}
      if(priorGuide)await tx.programStudyGuide.update({where:{id:priorGuide.id},data:guideData})
      else await tx.programStudyGuide.create({data:guideData})
      const exam=previous?.exam?await tx.exam.update({where:{id:previous.exam.id},data:{title:p.exam.title,passScore:p.exam.passScore,status:'READY'}}):
        await tx.exam.create({data:{unitId:unit.id,title:p.exam.title,passScore:p.exam.passScore,status:'READY'}})
      if(!examUnchanged){
        await tx.question.deleteMany({where:{examId:exam.id}})
        await tx.question.createMany({data:p.exam.questions.map((q,i)=>({examId:exam.id,...manualExamData(q,i+1)}))})
      }
      if(previous&&previous.content!==data.content){
        // Stale derived bank items must be rechecked rather than silently
        // reused in a future automated generation.
        await tx.questionBankItem.updateMany({where:{programId:p.programId,unitId:unit.id,status:'APPROVED'},data:{status:'PENDING_REVIEW'}})
      }
      await notifyAndAudit(tx,actor,p.programId,unit.id,previous?'MANUAL_UNIT_PACKAGE_UPDATED':'MANUAL_UNIT_PACKAGE_CREATED',{programId:p.programId,previous:previous?unitPackageRevision(previous):null,examReviewed:true,questions:p.exam.questions.length})
      return tx.unit.findUniqueOrThrow({where:{id:unit.id},include:manualUnitInclude})
    },{isolationLevel:'Serializable',timeout:30000})
    await notifyProgramNeedsQualityApproval(p.programId,'حفظ حزمة وحدة بشرية مع مراجعة امتحانها')
    return NextResponse.json({ok:true,unit:manualUnitView(result),message:'حُفظت الوحدة وامتحانها بعد تأكيد المطابقة. الدليل جاهز لمراجعة الإدارة والنشر وفق الآلية الحالية.'},{headers})
  }catch(e){return handle(e)}
}
export async function DELETE(req:NextRequest){
  try{
    const actor=await requireSupervisor()
    const body=await req.json().catch(()=>null)
    const programId=typeof body?.programId==='string'?body.programId:''
    const id=typeof body?.unitId==='string'?body.unitId:''
    const revision=typeof body?.expectedRevision==='string'?body.expectedRevision:''
    if(!programId||!id||!revision||body?.confirmCascade!==true)return fail('يلزم تأكيد حذف الوحدة وامتحانها وملحقاتها',400)
    await db.$transaction(async tx=>{
      await lockProgram(tx,actor,programId)
      const unit=await lockUnit(tx,programId,id,revision)
      const history=await academicHistory(tx,programId,unit.semester,unit)
      if(history.frozen||history.completed||unit.exam?._count.attempts)throw new UnitError('لا يمكن حذف وحدة لها تقدم أو نتائج أو محاولات محفوظة.')
      if(unit.exam&&await tx.examDraft.count({where:{examId:unit.exam.id,examType:'UNIT'}}))throw new UnitError('لا يمكن حذف امتحان له إجابات محفوظة.')
      const assignments=await tx.programAssignment.findMany({where:{programId,unitId:id},select:{id:true,_count:{select:{submissions:true}}}})
      if(assignments.some(a=>a._count.submissions))throw new UnitError('توجد تسليمات واجبات محفوظة لهذه الوحدة.')
      if(await tx.lectureSeries.count({where:{unitId:id}})||await tx.lectureVideoResource.count({where:{unitId:id}}))throw new UnitError('الوحدة مرتبطة بمحاضرات أو تسجيلات؛ أعد ربطها أولًا لحفظ سجل الحضور.')
      await tx.studyScheduleItem.deleteMany({where:{programId,OR:[{unitId:id},{studyGuideId:{in:unit.studyGuides.map(g=>g.id)}},{assignmentId:{in:assignments.map(a=>a.id)}},...(unit.exam?[{examId:unit.exam.id,type:'EXAM' as const}]:[])]}})
      await tx.programAssignment.deleteMany({where:{programId,unitId:id}})
      await tx.questionBankItem.deleteMany({where:{programId,unitId:id}})
      await tx.questionBankGenerationJob.deleteMany({where:{programId,unitId:id}})
      await tx.unit.delete({where:{id}})
      await notifyAndAudit(tx,actor,programId,id,'MANUAL_UNIT_PACKAGE_DELETED',{programId,title:unit.title,examId:unit.exam?.id,revision,linkedAssignments:assignments.length})
    },{isolationLevel:'Serializable',timeout:30000})
    await notifyProgramNeedsQualityApproval(programId,'حذف وحدة وامتحانها وملحقاتها')
    return NextResponse.json({ok:true},{headers})
  }catch(e){return handle(e)}
}
