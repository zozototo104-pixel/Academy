import {bookingStatus,officeSlotMs} from './campus-office'
import {db} from './db'
import {meetingAllowed} from './campus-membership'
import {humanRecipientAvailable} from './campus-meeting'
import {isVerifiedStudent,studentAdmissionOwnershipWhere} from './student-record-ownership'
import type {CampusTodayTask} from './campus-today'

type Student = Parameters<typeof studentAdmissionOwnershipWhere>[0]
type Appointment = {id:string; host:string; reference:string; appointment:Date|null}
type HostedAppointment = Appointment & {visitor:string; scope:string; booking:string|null}
const upcomingWindow = (at:Date) => ({gt:new Date(+at-officeSlotMs),lte:new Date(+at+30*60_000)})

async function readCurrentApplications(actor:Student) {
  return db.admissionApplication.findMany({
    where:studentAdmissionOwnershipWhere(actor),
    select:{id:true,programId:true,program:true,supervisionMode:true,status:true,
      supervisor:{select:{id:true,role:true,status:true}}},
    orderBy:[{createdAt:'desc'},{id:'desc'}],
  })
}

async function readAppointmentTasks(actor:Student,appointments:Appointment[],title:string,
  applications=readCurrentApplications,allowed=meetingAllowed):Promise<CampusTodayTask[]> {
  if (!appointments.length) return []
  // Keep both sides on the same current admission and authorized enrollment.
  const apps=await applications(actor)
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
    if (!await allowed({userId:actor.id,programId:app.programId,supervisorId:row.host})) continue
    tasks.push({kind:'meeting',programId:app.programId,programTitle:app.program,resourceId:row.id,
      title,endsAt:new Date(+row.appointment+officeSlotMs).toISOString(),dueAt:row.appointment.toISOString(),joinOpensAt:row.appointment.toISOString()})
  }
  return tasks
}

export async function readStudentTodayMeetings(actor:Student,at:Date,programId?:string):Promise<CampusTodayTask[]> {
  const appointments=await db.campusOfficeLine.findMany({
    where:{visitor:actor.id,scope:'advisor',booking:'confirmed',appointment:upcomingWindow(at)},
    select:{id:true,host:true,reference:true,appointment:true},
    orderBy:[{appointment:'asc'},{id:'asc'}],
    take:20,
  })
  return (await readAppointmentTasks(actor,appointments,'موعد مؤكد مع المشرف')).filter(task=>!programId||task.programId===programId)
}

const staffAppointmentReaders={
  slots:async(host:string,at:Date)=>db.campusOfficeLine.findMany({
    where:{host,scope:'advisor',booking:'confirmed',appointment:upcomingWindow(at)},
    select:{id:true,host:true,visitor:true,reference:true,appointment:true,scope:true,booking:true},
    orderBy:[{appointment:'asc'},{id:'asc'}],
    take:20,
  }),
  students:async(ids:string[])=>db.user.findMany({
    where:{id:{in:ids},role:'STUDENT',status:'ACTIVE',emailVerifiedAt:{not:null}},
    select:{id:true,role:true,email:true,status:true,emailVerifiedAt:true},
  }),
  applications:readCurrentApplications,
  allowed:meetingAllowed,
}

export async function readSupervisorTodayMeetings(
  actor:{id:string; role:'SUPERVISOR'|'ADMIN'},at:Date,readers=staffAppointmentReaders,
):Promise<CampusTodayTask[]> {
  // The office's advisor inbox only admits the actual supervisor, not every admin.
  if (actor.role!=='SUPERVISOR') return []
  const rows:HostedAppointment[]=await readers.slots(actor.id,at)
  const horizon=+upcomingWindow(at).lte
  const byVisitor=new Map<string,HostedAppointment[]>()
  for (const row of rows) {
    if (row.host!==actor.id || row.scope!=='advisor' || !row.appointment || +row.appointment>horizon) continue
    const status=bookingStatus(row,at)
    if (status!=='confirmed' && status!=='current') continue
    const slots=byVisitor.get(row.visitor)??[]
    slots.push(row)
    byVisitor.set(row.visitor,slots)
  }
  if (!byVisitor.size) return []
  const students=await readers.students([...byVisitor.keys()])
  const tasks:CampusTodayTask[]=[]
  for (const student of students) {
    if (student.status!=='ACTIVE' || !isVerifiedStudent(student)) continue
    tasks.push(...await readAppointmentTasks(student,byVisitor.get(student.id)??[],
      'موعد إشراف مؤكّد',readers.applications,readers.allowed))
  }
  return tasks
}
