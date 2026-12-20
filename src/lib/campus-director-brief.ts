import {db} from './db'
import {isVerifiedStudent,studentAdmissionOwnershipWhere} from './student-record-ownership'
import {directorMayOwnCase} from './campus-director-read'

// Called only for a session-authorized visit or its recommendation. Neither
// the owner nor the record id comes from the person requesting the brief.
export async function directorBrief(item:{caseId:string;ownerId:string;caseType:string;caseDecidedAt:Date}){
  const owner=await db.user.findUnique({where:{id:item.ownerId},select:{id:true,email:true,emailVerifiedAt:true,role:true,status:true}})
  if(!owner||!directorMayOwnCase(owner))return null
  if(item.caseType==='UNIT_PROPOSAL_REJECTED'){
    if(owner.role!=='SUPERVISOR')return null
    const scope={id:item.caseId,supervisorId:owner.id,status:'REJECTED',resolvedAt:item.caseDecidedAt}
    const pointer=await db.supervisorUnitProposal.findFirst({where:scope,select:{programId:true}})
    if(!pointer)return null
    const {readDirectorAcademicEvidence}=await import('./campus-director-academic-evidence')
    const evidence=await readDirectorAcademicEvidence({
      source:'UNIT_PROPOSAL',ownerId:owner.id,programId:pointer.programId,caseId:item.caseId,caseDecidedAt:item.caseDecidedAt,
    })
    if(!evidence?.rejection)return null
    const [proposal,program]=await Promise.all([
      db.supervisorUnitProposal.findFirst({where:{...scope,programId:pointer.programId},
        select:{title:true,details:true,adminNote:true}}),
      db.program.findUnique({where:{id:pointer.programId},select:{titleAr:true}}),
    ])
    if(!proposal||!program)return null
    return {date:item.caseDecidedAt.toISOString(),title:program.titleAr,subject:'رفض مقترح المنهج المشترك · '+proposal.title,
      request:proposal.details,decision:proposal.adminNote}
  }
  if(!isVerifiedStudent(owner))return null
  const where={id:item.caseId,userId:item.ownerId,status:'REJECTED',decidedAt:item.caseDecidedAt}
  const date=item.caseDecidedAt.toISOString()
  if(item.caseType==='INSTALLMENT_REJECTED'){
    const row=await db.tuitionInstallmentAppeal.findFirst({where,select:{admissionId:true,programId:true,
      reason:true,requestedInitialAmount:true,proposedSchedule:true,adminNote:true}})
    if(!row)return null
    const admission=await db.admissionApplication.findFirst({where:{...studentAdmissionOwnershipWhere(owner),id:row.admissionId,
      programId:row.programId},select:{program:true}})
    if(!admission)return null
    return {date,title:admission.program,subject:'طلب تقسيط · الدفعة المطلوبة '+row.requestedInitialAmount,
      request:[row.reason,row.proposedSchedule].filter(Boolean).join(' · '),decision:row.adminNote}
  }
  if(item.caseType!=='REOPEN_REJECTED')return null
  const record=await db.reopenAppeal.findFirst({where,select:{programId:true,enrollmentId:true,unitId:true,semester:true,reason:true,decisionNote:true}})
  if(!record)return null
  const enrollment=await db.enrollment.findFirst({where:{id:record.enrollmentId,userId:item.ownerId,programId:record.programId},
    select:{program:{select:{titleAr:true}}}})
  if(!enrollment)return null
  const unit=record.unitId?await db.unit.findFirst({where:{id:record.unitId,programId:record.programId,semester:record.semester},select:{title:true}}):null
  const academicStatuses=await (await import('./campus-director-brief-academic'))
    .readDirectorBriefAcademicStatuses({
      ownerId:item.ownerId,programId:record.programId,enrollmentId:record.enrollmentId,
      semester:record.semester,unitId:record.unitId,
    }).catch(()=>null)
  return {date,title:enrollment.program.titleAr,subject:'إعادة فتح · الفصل '+record.semester+
    (record.unitId?' · '+(unit?.title??'عنوان الوحدة غير متاح'):''),request:record.reason,decision:record.decisionNote,academicStatuses}
}
