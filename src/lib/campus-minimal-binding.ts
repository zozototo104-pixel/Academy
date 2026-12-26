import { ACADEMIC_RESEARCHER_SLUG, isAcademicResearchIntakeOpen } from './academic-research'
import type { CampusToolName } from './campus-agent'
import { readCampusAccountContext } from './campus-account-status'
import type { CampusContext } from './campus-context'
import { campusActorEmailDigest, campusSupervisorRosterDigest, type CampusReadBinding } from './campus-read-binding'
import { db } from './db'
import { shouldRequireEmailVerification } from './email-verification'
import { isGenericAllSpecializationsProgram } from './program-tracks'
import { isVerifiedStudent } from './student-record-ownership'
import { supervisorAppealScope } from './supervisor-appeal-scope'

export type CampusMinimalSessionUser = {
  id: string
  name?: string | null
  role: string
  status: string
  email: string
  emailVerifiedAt?: Date | string | null
} | null

const publicTools = new Set<CampusToolName>([
  'programs.catalog', 'scholarships.offers', 'admissions.application_help', 'support.access_help',
])

function sessionRole(user: CampusMinimalSessionUser) {
  if (!user) return 'GUEST'
  if (user.status !== 'ACTIVE') return 'DISABLED'
  if (user.role === 'ADMIN' || user.role === 'SUPERVISOR') return user.role
  if (isVerifiedStudent(user)) return 'STUDENT'
  if (user.role === 'VISITOR' && !shouldRequireEmailVerification(user)) return 'VISITOR'
  return 'UNVERIFIED'
}

async function publicProgramCards() {
  const programs = await db.program.findMany({
    where: { active: true, registrationStatus: 'OPEN' },
    select: {
      id: true, slug: true, titleAr: true, titleEn: true, category: true,
      credentialType: true, active: true, registrationStatus: true, admissionRules: true,
    },
    orderBy: [{ order: 'asc' }, { titleAr: 'asc' }],
  })
  return programs.filter(program =>
    !isGenericAllSpecializationsProgram(program) &&
    !program.slug.startsWith('qa-full-journey-') &&
    program.slug !== 'launch-quality-diagnostic-program' &&
    !program.titleAr.startsWith('برنامج جودة رحلة كاملة QA') &&
    !program.titleEn?.startsWith('QA Full Journey Program') &&
    (program.slug !== ACADEMIC_RESEARCHER_SLUG || isAcademicResearchIntakeOpen(program)),
  ).map(program => ({
    desk: program.slug === ACADEMIC_RESEARCHER_SLUG ? 'research' : 'admissions-officer',
    title: program.titleAr,
    programId: program.id,
    detail: '',
    href: '/apply?program=' + encodeURIComponent(program.id),
    label: 'فتح طلب الالتحاق',
  }))
}

/**
 * Binding after AI understanding, before any service reader.
 *
 * This deliberately does not call the broad keyword-context path:
 * those keyword-driven paths read petitions, thesis/researcher records and
 * broad cards before the proposed service is known. Only identity/program
 * scope needed to authorize the proposed closed services is read here;
 * the ordered executor then invokes that service's own bound reader.
 */
export type CampusMinimalBindingOptions = {
  needsPublicPrograms?: boolean
  needsPrivateAccount?: boolean
  needsDirectorAccess?: boolean
  accountFocus?: 'identity' | 'programs'
}

export async function readCampusMinimalBinding(
  user: CampusMinimalSessionUser,
  services: readonly CampusToolName[],
  options?: CampusMinimalBindingOptions,
): Promise<{ context: CampusContext; binding: CampusReadBinding; minimalBinding: true }> {
  const role = sessionRole(user)
  const proposed = new Set(services)
  const wantsPublic =
    options?.needsPublicPrograms === true ||
    services.some(service =>
      service === 'programs.catalog' || service === 'scholarships.offers' || service === 'admissions.application_help',
    )
  const wantsPrivate =
    options?.needsPrivateAccount === true ||
    services.some(service => !publicTools.has(service))

  let context: CampusContext = { role, name: user?.name ?? null, programs: [], cards: [] }
  let binding: CampusReadBinding = {
    actorId: user?.id ?? null,
    ...(user?.email ? { actorEmailDigest: campusActorEmailDigest(user.email) } : {}),
    role,
    enrolled: [],
    admissions: [],
    publicProgramIds: [],
  }

  if (wantsPrivate && role === 'STUDENT') {
    const accountFocus = services.length>0&&services.every(service=>service==='account.context')&&!options?.needsPrivateAccount&&!options?.needsPublicPrograms ? options?.accountFocus : undefined
    const account = await readCampusAccountContext(accountFocus,binding)
    context = account.context
    binding = account.binding
  }

  if (wantsPublic) {
    if (proposed.has('scholarships.offers')) {
      const { readCampusPublicCards } = await import('./campus-context')
      const publicView = await readCampusPublicCards()
      context = { ...context, cards: [...context.cards, ...publicView.cards], grantStatus: publicView.grantStatus }
      binding = {
        ...binding,
        publicProgramIds: [...new Set(publicView.cards
          .filter(card => card.label === 'فتح طلب الالتحاق' && !!card.programId)
          .map(card => card.programId!))],
      }
    } else {
      const cards = await publicProgramCards()
      context = { ...context, cards: [...context.cards, ...cards] }
      binding = { ...binding, publicProgramIds: cards.map(card => card.programId) }
    }
  }

  if (role === 'STUDENT' && proposed.has('certificates.status') && user) {
    const certificates = await db.certificate.findMany({
      where: {
        valid: true, revokedAt: null,
        OR: [
          { userId: user.id },
          { userId: null, admission: { is: { userId: user.id } } },
          { userId: null, enrollment: { is: { userId: user.id, status: 'COMPLETED' } } },
        ],
      },
      select: {
        id: true,
        enrollment: { select: { programId: true } },
        admission: { select: { programId: true } },
      },
    })
    binding = {
      ...binding,
      certificates: certificates.flatMap(certificate => {
        const admissionProgramId = certificate.admission?.programId ?? null
        const enrollmentProgramId = certificate.enrollment?.programId ?? null
        if (admissionProgramId && enrollmentProgramId && admissionProgramId !== enrollmentProgramId) return []
        return [{ programId: admissionProgramId ?? enrollmentProgramId, certificateId: certificate.id }]
      }),
    }
  }

  if (role === 'SUPERVISOR' && user) {
    if (proposed.has('director.case') || options?.needsDirectorAccess === true) {
      const { directorMayOwnCase } = await import('./campus-director-read')
      context = { ...context, supervisorDirectorAccess: directorMayOwnCase(user) }
    }
    // The existing bound director reader revalidates the official current
    // supervisor roster. Capture that same frozen scope for an eligible
    // supervisor director case; public procedure is excluded by the caller.
    if (proposed.has('supervisor.students') || proposed.has('director.case') && context.supervisorDirectorAccess === true) {
      const scope = await supervisorAppealScope(user)
      const pairs = scope && 'OR' in scope && scope.OR ? scope.OR : []
      const assignedProgramIds = [...new Set(pairs.map(pair => pair.programId))]
      const supervisorPrograms = assignedProgramIds.length
        ? (await db.program.findMany({
            where: { id: { in: assignedProgramIds } },
            select: { id: true, titleAr: true },
          })).map(program => ({ id: program.id, title: program.titleAr }))
        : []
      binding = {
        ...binding,
        supervisorRosterDigest: campusSupervisorRosterDigest(pairs),
        supervisorPrograms,
      }
    }
  }

  return { context, binding, minimalBinding: true }
}
