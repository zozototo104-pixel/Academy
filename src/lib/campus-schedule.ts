import type { CampusContext, CampusProgram } from './campus-context'

export type ScheduleEntry = {
  kind: 'دعوة شخصية' | 'موعد إشراف' | 'محاضرة البرنامج'
  startsAt: string
  sessionId?: string
  pending?: boolean
  detail: string
  href: string
  label: string
}

// Personal invitations have no program binding. Never label them as cohort lectures.
export function studentSchedule(account: CampusContext, program?: CampusProgram): ScheduleEntry[] {
  if (account.role !== 'STUDENT' && account.role !== 'VISITOR') return []
  const rows = (account.personalMeetings ?? []).filter(row => account.role === 'STUDENT' || row.kind === 'دعوة شخصية')
  if (account.role === 'STUDENT' && program?.state === 'active') {
    if (program.humanSupervisor && program.officeAppointment) rows.push(program.officeAppointment)
    if (program.lectures) for (const card of account.cards) {
      if (card.programId !== program.id || !card.sessionId || !card.startsAt) continue
      rows.push({ kind: 'محاضرة البرنامج', sessionId:card.sessionId, startsAt: card.startsAt, detail: card.title+' · '+card.detail,
        label: 'عرض المحاضرة', href: '/campus/lectures/'+encodeURIComponent(program.id)+'?view=meetings' })
    }
  }
  return rows.sort((a,b) => Number(!!a.pending)-Number(!!b.pending) || Date.parse(a.startsAt)-Date.parse(b.startsAt))
}
