import {officeSlotMs} from './campus-office'
import {db} from './db'
import {meetingAllowed} from './campus-membership'
import {humanRecipientAvailable} from './campus-meeting'
import {studentAdmissionOwnershipWhere} from './student-record-ownership'
import type {CampusTodayTask} from './campus-today'

export async function readStudentTodayMeetings(actor:Parameters<typeof studentAdmissionOwnershipWhere>[0],at:Date):Promise<CampusTodayTask[]> {
  const appointments=await db.campusOfficeLine.findMany({
    where:{visitor:actor.id,scope:'advisor',booking:'confirmed',
      appointment:{gt:new Date(+at-officeSlotMs),lte:new Date(at.getTime()+30*60_000)}},
    select:{id:true,host:true,reference:true,appointment:true},
    orderBy:[{appointment:'asc'},{id:'asc'}],
    take:20,
  })
  if (!appointments.length) return []
  // Mirror the direct office's current application selection, never use a stale appointment as authorization.
  const apps=await db.admissionApplication.findMany({
    where:studentAdmissionOwnershipWhere(actor),
    select:{id:true,programId:true,program:true,supervisionMode:true,status:true,
      supervisor:{select:{id:true,role:true,status:true}}},
    orderBy:[{createdAt:'desc'},{id:'desc'}],
  })
  const current=new Set<string>()
  const byReference=new Map<string,(typeof apps)[number]>()
  for (const item of apps) {
    if (!item.programId || current.has(item.programId)) continue
    current.add(item.programId)
    byReference.set(item.id,item)
  }
  const tasks:CampusTodayTask[]=[]
  for (const row of appointments) {
    const app=byReference.get(row.reference)
    if (!app?.programId || !row.appointment || !humanRecipientAvailable(app,row.host)) continue
    if (!await meetingAllowed({userId:actor.id,programId:app.programId,supervisorId:row.host})) continue
    tasks.push({kind:'meeting',programId:app.programId,programTitle:app.program,resourceId:row.id,
      title:'موعد مؤكد مع المشرف',endsAt:new Date(+row.appointment+officeSlotMs).toISOString(),dueAt:row.appointment.toISOString(),joinOpensAt:row.appointment.toISOString()})
  }
  return tasks
}
