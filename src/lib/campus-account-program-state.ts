import {enrollmentArchiveMode,WAITING_HUMAN_ENROLLMENT_STATUS} from './enrollment-status'
import {parseStudentStudyMode} from './study-mode-choice'

/** Shared by the campus doors and the bound account-status reader. */
export function campusEnrollmentProgramState(enrollment:Parameters<typeof enrollmentArchiveMode>[0],now:Date){
 return enrollment.status===WAITING_HUMAN_ENROLLMENT_STATUS?'waiting' as const:enrollment.status==='PENDING_PAYMENT'?'unpaid' as const:enrollmentArchiveMode(enrollment,now)??'active' as const
}
export function campusApplicationProgramState(status:string){
 return status==='REJECTED'?'rejected' as const:status==='AWAITING_FEE'||status==='AWAITING_TUITION'?'unpaid' as const:'pending' as const
}
export function campusOwnWaitingReservation(app:{status:string;programId:string|null;learningWaitingRegistration:{userId:string;programId:string;activatedAt:Date|null;releasedAt:Date|null}|null},userId:string){
 const w=app.learningWaitingRegistration
 return w&&w.userId===userId&&w.programId===app.programId&&!w.activatedAt&&!w.releasedAt&&app.status==='AWAITING_TUITION'
}
export {parseStudentStudyMode}
