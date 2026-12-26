import { db } from './db'
import { enrollmentArchiveMode, OPEN_ENROLLMENT_STATUSES, studyPeriodFields } from './enrollment-status'
import { assignedHumanSupervisorForStudent } from './supervisor-scope'

export async function campusMembership(userId:string) {
  const [enrollments, waiting] = await Promise.all([
    db.enrollment.findMany({
      where:{userId,status:{in:[...OPEN_ENROLLMENT_STATUSES]}},
      include:{program:{select:studyPeriodFields}},
    }),
    db.learningWaitingRegistration.findMany({
      where:{userId,activatedAt:null,releasedAt:null,admission:{userId,status:'AWAITING_TUITION'}},
      select:{programId:true},
    }),
  ])
  const current = enrollments.filter(e=>!enrollmentArchiveMode(e)).map(e=>e.programId)
  const graduates = enrollments.filter(e=>enrollmentArchiveMode(e)==='GRADUATED').map(e=>e.programId)
  return {current,graduates,waiting:waiting.map(w=>w.programId)}
}

export async function meetingAllowed(link:{userId:string|null;programId:string|null;supervisorId:string|null}) {
  if(!link.userId || !link.programId || !link.supervisorId) return false
  const [membership,assigned] = await Promise.all([
    campusMembership(link.userId), assignedHumanSupervisorForStudent(link.userId,link.programId),
  ])
  return membership.current.includes(link.programId) && assigned?.supervisorId===link.supervisorId
}
