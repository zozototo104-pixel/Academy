import type { Prisma } from '@prisma/client'

export class UnitDeletionError extends Error {
  constructor(message:string,readonly status=409){super(message)}
}
export function unitMutationConflict(error:unknown){
  const e=error as {code?:string;meta?:{code?:string}}
  return e?.code==='P2003'||e?.code==='P2034'||e?.code==='P2025'||(e?.code==='P2010'&&['40001','40P01','23503'].includes(String(e.meta?.code)))
}

// Call with a program lock first, then unit and exam locks. All checks and
// cleanup belong to the same transaction. The database FK is an independent
// final barrier against deleting any attempt, including STARTED.
export async function lockUnitDeletion(tx:Prisma.TransactionClient,programId:string,unitId:string){
  await tx.$queryRaw`SELECT "id" FROM "Unit" WHERE "id" = ${unitId} AND "programId" = ${programId} FOR UPDATE`
  await tx.$queryRaw`SELECT "id" FROM "Exam" WHERE "unitId" = ${unitId} AND EXISTS (SELECT 1 FROM "Unit" WHERE "id" = ${unitId} AND "programId" = ${programId}) FOR UPDATE`
  const unit=await tx.unit.findFirst({where:{id:unitId,programId},select:{id:true,title:true,status:true,semester:true,exam:{select:{id:true,_count:{select:{attempts:true}}}},studyGuides:{select:{id:true}}}})
  if(!unit)throw new UnitDeletionError('الوحدة غير موجودة',404)
  return unit
}
type DeletionUnit=Awaited<ReturnType<typeof lockUnitDeletion>>
export async function assertUnitDeletionAllowed(tx:Prisma.TransactionClient,programId:string,unit:DeletionUnit){
  if(unit.exam?._count.attempts)throw new UnitDeletionError('الوحدة فيها محاولات طلاب، بما فيها المحاولات التي بدأت ولم تُسلّم؛ لا يمكن حذفها.')
  if(unit.exam&&await tx.examDraft.count({where:{examId:unit.exam.id,examType:'UNIT'}}))throw new UnitDeletionError('لا يمكن حذف امتحان له إجابات محفوظة.')
  const enrollments=await tx.enrollment.findMany({where:{programId},select:{id:true,status:true,certificateNo:true,completedUnits:true}})
  for(const e of enrollments){
    if(e.certificateNo||['CERTIFIED','COMPLETED'].includes(e.status))throw new UnitDeletionError('توجد نتائج أكاديمية محفوظة أو خريجون؛ يلزم إصدار منهج جديد.')
    let completed:unknown
    try{completed=JSON.parse(e.completedUnits||'[]')}catch{throw new UnitDeletionError('تعذر التحقق من تقدم الطلاب؛ راجع الإدارة.')}
    if(!Array.isArray(completed)||completed.includes(unit.id))throw new UnitDeletionError('لا يمكن حذف وحدة لها تقدم دراسي محفوظ.')
  }
  if(enrollments.length&&await tx.semesterResultApproval.count({where:{enrollmentId:{in:enrollments.map(e=>e.id)},semester:unit.semester,status:'APPROVED'}}))throw new UnitDeletionError('توجد نتائج فصلية معتمدة لهذه الوحدة.')
  const [jobs,bankJobs,intents,drafts,series,videos]=await Promise.all([
    tx.unitGenerationJob.count({where:{unitId:unit.id,status:{in:['QUEUED','RUNNING','PAUSED']}}}),
    tx.questionBankGenerationJob.count({where:{programId,unitId:unit.id,status:{in:['QUEUED','RUNNING','PAUSED']}}}),
    tx.unitRegenerationIntent.count({where:{unitId:unit.id,status:'PENDING'}}),
    tx.unitRegenerationDraft.count({where:{unitId:unit.id,status:'PENDING'}}),
    tx.lectureSeries.count({where:{unitId:unit.id}}),
    tx.lectureVideoResource.count({where:{unitId:unit.id}}),
  ])
  if(jobs||bankJobs||intents||drafts)throw new UnitDeletionError('يوجد عمل توليد أو إصلاح قيد التنفيذ؛ أنهه أو ألغِه أولًا.')
  if(series||videos)throw new UnitDeletionError('الوحدة مرتبطة بمحاضرات أو تسجيلات؛ أعد ربطها أولًا لحفظ سجل الحضور.')
  const assignments=await tx.programAssignment.findMany({where:{programId,unitId:unit.id},select:{id:true,_count:{select:{submissions:true}}}})
  if(assignments.some(a=>a._count.submissions))throw new UnitDeletionError('توجد تسليمات واجبات محفوظة لهذه الوحدة.')
  return assignments
}
export async function deleteUnusedUnitPackage(tx:Prisma.TransactionClient,programId:string,unit:DeletionUnit){
  const assignments=await assertUnitDeletionAllowed(tx,programId,unit)
  const id=unit.id
  await tx.studyScheduleItem.deleteMany({where:{programId,OR:[{unitId:id},{studyGuideId:{in:unit.studyGuides.map(g=>g.id)}},{assignmentId:{in:assignments.map(a=>a.id)}},...(unit.exam?[{examId:unit.exam.id,type:'EXAM' as const}]:[])]}})
  await tx.programAssignment.deleteMany({where:{programId,unitId:id}})
  await tx.questionBankItem.deleteMany({where:{programId,unitId:id}})
  await tx.questionBankGenerationJob.deleteMany({where:{programId,unitId:id}})
  await tx.unit.delete({where:{id}})
  return {linkedAssignments:assignments.length}
}
