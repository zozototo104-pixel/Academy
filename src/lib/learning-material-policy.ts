import type { PlanActor } from './learning-plan-policy'
export type MaterialStatus = 'EXPECTED' | 'RECEIVED' | 'CONFIRMED'
export type MaterialAction = 'receive' | 'confirm' | 'reopen' | 'reschedule'
export function canManageMaterial(actor: PlanActor, supervisorId: string, status: MaterialStatus, action: MaterialAction) {
  if (actor.role !== 'ADMIN' && !(actor.role === 'SUPERVISOR' && actor.id === supervisorId)) return false
  if (action === 'receive' || action === 'reschedule') return status === 'EXPECTED'
  return actor.role === 'ADMIN' && (action === 'confirm' ? status === 'RECEIVED' : status !== 'EXPECTED')
}
export function materialBookMatches(book: {programId:string;semester:number|null}, programId:string, semester:number) {
  return book.programId === programId && (book.semester === null || book.semester === semester)
}
export function materialOverdue(status: MaterialStatus, sourcePresent: boolean, dueAt: Date, now = new Date()) {
  return dueAt <= now && (status === 'EXPECTED' || !sourcePresent)
}
