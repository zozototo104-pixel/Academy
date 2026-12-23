import {studentAdmissionOwnershipWhere,studentPaymentOwnershipWhere} from './student-record-ownership'
import {excludeTrainerPayments} from './trainer-portal-scope'
import type {Prisma} from '@prisma/client'
import {campusBoundActorMatches,type CampusBoundScope} from './campus-read-binding'

type Actor={id:string;role:string;status:string;email:string;emailVerifiedAt?:Date|string|null}

/** An internal scope never replaces fresh ownership/eligibility checks.
 * It is an additional intersection for readers using the old portal SQL. */
export function campusStudentScopeAllows(scope:CampusBoundScope|undefined,user:Actor,programId?:string):boolean{
  if(!scope)return true
  if(scope.kind==='public'||!campusBoundActorMatches(scope,user))return false
  return scope.kind==='programme'?Boolean(programId&&programId===scope.programId):programId===undefined
}
export function campusAdmissionIdWhere(scope:CampusBoundScope|undefined){
  return scope?{id:{in:[...scope.admissionIds]}}:{}
}
export function campusEnrollmentIdWhere(scope:CampusBoundScope|undefined){
  return scope?{id:{in:[...scope.enrollmentIds]}}:{}
}
/** Every non-null relation must be inside the bound snapshot. The
 * reader's original ownership predicates remain mandatory. A programme
 * invoice cannot be unlinked from both the application and enrolment. */
export function campusPaymentLinksWhere(scope:CampusBoundScope|undefined):Prisma.PaymentWhereInput[]{
  if(!scope)return []
  const admissionIds=[...scope.admissionIds],enrollmentIds=[...scope.enrollmentIds]
  return [
    {OR:[{admissionId:null},{admissionId:{in:admissionIds}}]},
    {OR:[{enrollmentId:null},{enrollmentId:{in:enrollmentIds}}]},
    ...(scope.kind==='programme'?[{OR:[{admissionId:{in:admissionIds}},{enrollmentId:{in:enrollmentIds}}]}]:[]),
  ]
}
export function campusPaymentLinksAllow(scope:CampusBoundScope|undefined,record:{admissionId:string|null;enrollmentId:string|null}){
  if(!scope)return true
  if(record.admissionId!==null&&!scope.admissionIds.includes(record.admissionId))return false
  if(record.enrollmentId!==null&&!scope.enrollmentIds.includes(record.enrollmentId))return false
  return scope.kind==='account'||record.admissionId!==null||record.enrollmentId!==null
}

/** Canonical strict finance intersection used by invoices, grants and
 * tuition balance evidence. No non-null relation gets a free path.
 * Caller must already have verified the current authenticated actor. */
export function campusBoundPaymentOwnerWhere(scope:CampusBoundScope,actor:{id:string;email:string;role:string},programId?:string):{AND:Prisma.PaymentWhereInput[]}{
  if(scope.kind==='public'||scope.actorId!==actor.id||scope.role!=='STUDENT'||actor.role!==scope.role||
    scope.kind==='programme'&&scope.programId!==programId)return {AND:[{id:{in:[]}}]}
  const admission={...studentAdmissionOwnershipWhere(actor),...campusAdmissionIdWhere(scope),...(programId?{programId}:{})}
  const enrollment={userId:actor.id,...campusEnrollmentIdWhere(scope),...(programId?{programId}:{})}
  return {AND:[
    studentPaymentOwnershipWhere(actor),excludeTrainerPayments,
    {OR:[{userId:actor.id},{userId:null}]},
    {OR:[{admissionId:null},{admission:{is:admission}}]},
    {OR:[{enrollmentId:null},{enrollment:{is:enrollment}}]},
    ...campusPaymentLinksWhere(scope),
  ]}
}
