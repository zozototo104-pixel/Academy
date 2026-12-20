import {db} from './db'
import {isVerifiedStudent,studentAdmissionOwnershipWhere} from './student-record-ownership'

// Called only for a session-authorized visit or its recommendation. Neither
// the owner nor the record id comes from the person requesting the brief.
export async function directorBrief(item:{caseId:string;ownerId:string;caseType:string;caseDecidedAt:Date}){
  const owner=await db.user.findUnique({where:{id:item.ownerId},select:{id:true,email:true,emailVerifiedAt:true,role:true,status:true}})
  if(!owner||owner.status!=='ACTIVE'||!isVerifiedStudent(owner))return null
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
  return {date,title:enrollment.program.titleAr,subject:'إعادة فتح · الفصل '+record.semester+
    (record.unitId?' · '+(unit?.title??'عنوان الوحدة غير متاح'):''),request:record.reason,decision:record.decisionNote}
}
