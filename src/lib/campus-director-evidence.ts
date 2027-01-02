import type {CampusDirectorRecommendation, Prisma} from '@prisma/client'
import {isVerifiedStudent,studentAdmissionOwnershipWhere} from './student-record-ownership'

type Case=Pick<CampusDirectorRecommendation,'caseType'|'caseId'|'caseDecidedAt'|'programId'|'ownerId'|'authorId'|'decidedAt'|'status'>

// This read never grants an attempt or changes tuition. Only a later official
// decision in exactly the original scope can be offered for manual verification.
export async function directorEvidence(tx:Prisma.TransactionClient,record:Case,now:Date) {
  const {caseId,caseDecidedAt,programId,ownerId,decidedAt}=record
  if(record.status!=='APPROVED_NOT_EXECUTED'||!decidedAt||!programId)return null
  const owner=await tx.user.findUnique({where:{id:ownerId},select:{id:true,email:true,role:true,emailVerifiedAt:true,status:true}})
  if(!owner||owner.status!=='ACTIVE'||!isVerifiedStudent(owner))return null
  const original={id:caseId,userId:ownerId,programId,status:'REJECTED',decidedAt:caseDecidedAt}
  const scope={userId:ownerId,programId,createdAt:{gt:decidedAt}}
  const orderBy=[{createdAt:'desc' as const},{id:'desc' as const}]
  const select={id:true,status:true,decidedById:true,decidedAt:true,createdAt:true}
  let proof
  if(record.caseType==='REOPEN_REJECTED'){
    const old=await tx.reopenAppeal.findFirst({where:original,select:{enrollmentId:true,semester:true,unitId:true}})
    if(!old||!await tx.enrollment.findFirst({where:{id:old.enrollmentId,userId:ownerId,programId},select:{id:true}}))return null
    proof=await tx.reopenAppeal.findFirst({where:{...scope,...old},orderBy,select})
  }else if(record.caseType==='INSTALLMENT_REJECTED'){
    const old=await tx.tuitionInstallmentAppeal.findFirst({where:original,select:{admissionId:true}})
    if(!old||!await tx.admissionApplication.findFirst({where:{id:old.admissionId,programId,...studentAdmissionOwnershipWhere(owner)},select:{id:true}}))return null
    const plan=await tx.tuitionInstallmentAppeal.findFirst({where:{...scope,admissionId:old.admissionId},orderBy,
      select:{...select,approvedInitialAmount:true,firstSemesterRequiredAmount:true,finalRequiredAmount:true}})
    if(!plan||plan.approvedInitialAmount==null||plan.firstSemesterRequiredAmount==null||plan.finalRequiredAmount==null)return null
    proof=plan
  }else return null
  if(!proof||proof.status!=='APPROVED'||!proof.decidedAt||proof.decidedAt<proof.createdAt||proof.decidedAt>now||
    !proof.decidedById||proof.decidedById===record.authorId||proof.decidedById===ownerId)return null
  const admin=await tx.user.findFirst({where:{id:proof.decidedById,role:'ADMIN'},select:{id:true}})
  if(!admin)return null
  return {executionRef:record.caseType+':'+proof.id,executedAt:proof.decidedAt,executedById:admin.id}
}
