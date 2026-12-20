import type { Prisma } from '@prisma/client'
import { JOIN_WINDOW_MINUTES } from './lectures/student'
import {db} from '@/lib/db'

// Keep the board and lecturer's office on the platform's inclusive join window.
export function campusLectureWindow(now: Date) {
  return {
    status: { in: ['LIVE', 'SCHEDULED'] },
    startsAt: { lte: new Date(now.getTime() + JOIN_WINDOW_MINUTES * 60_000) },
    endsAt: { gte: now },
  } satisfies Prisma.LectureSessionWhereInput
}

// No access to unit content without the same progression check as official join.
export async function lectureOpen(userId:string,series:{unitId?:string|null;programId:string}){
  if(!series.unitId)return true
  const unit=await db.unit.findFirst({where:{id:series.unitId,programId:series.programId},select:{semester:true,program:{select:{category:true}}}})
  if(!unit)return false
  const semester=Number(unit.semester||1)
  if(semester===1)return true
  const enrollment=await db.enrollment.findUnique({where:{userId_programId:{userId,programId:series.programId}},select:{id:true}})
  if(!enrollment)return false
  const {progressionGate}=await import('@/lib/progression')
  return (await progressionGate(db,{id:enrollment.id,userId,programId:series.programId},semester,unit.program.category)).open
}
