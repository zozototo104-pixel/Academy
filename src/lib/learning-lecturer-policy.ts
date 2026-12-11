import type { Prisma } from '@prisma/client'
import type { PlanActor } from './learning-plan-policy'

// This scope is used ONLY by the optional material coordination routes.
export function learningMaterialScope(actor: PlanActor): Prisma.ProgramLearningPlanWhereInput {
  if (actor.role === 'ADMIN') return {}
  if (actor.role !== 'SUPERVISOR') return { programId: { in: [] } }
  return { OR: [{ supervisorId: actor.id }, { lecturers: { some: { lecturerId: actor.id, active: true } } }] }
}
export function canReceiveAsLecturer(actor: PlanActor, assigned: boolean, status: string, action: string) {
  return actor.role === 'SUPERVISOR' && assigned && status === 'EXPECTED' && action === 'receive'
}
