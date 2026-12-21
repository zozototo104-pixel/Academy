import { ACADEMIC_RESEARCHER_SLUG, isAcademicResearchIntakeOpen } from '@/lib/academic-research'
import { db } from '@/lib/db'
import { isGenericAllSpecializationsProgram } from '@/lib/program-tracks'

const LIMIT = 12
type ProgramFact = Readonly<{ title: string; category: string }>
export type CampusCatalogRead =
  | { status: 'ok'; programs: ProgramFact[]; truncated: boolean }
  | { status: 'unavailable' }

/** Public admissions offerings, not a student's application or entitlement.
 * No curriculum, staff data, application record, or claim of a reserved seat.
 */
export async function readCampusCatalogFacts(): Promise<CampusCatalogRead> {
  try {
    const rows = await db.program.findMany({
      where: {
        active: true, registrationStatus: 'OPEN', category: { notIn: ['SERVICE', 'ACCREDITATION'] },
        AND: [
          { OR: [{ credentialType: null }, { credentialType: { not: 'SERVICE' } }] },
          { NOT: { slug: { startsWith: 'qa-full-journey-' } } },
          { NOT: { slug: 'launch-quality-diagnostic-program' } },
          { NOT: { titleAr: { startsWith: 'برنامج جودة رحلة كاملة QA' } } },
          { OR: [{ titleEn: null }, { NOT: { titleEn: { startsWith: 'QA Full Journey Program' } } }] },
        ],
      },
      select: {
        slug: true, titleAr: true, titleEn: true, category: true, credentialType: true,
        active: true, registrationStatus: true, admissionRules: true,
      },
      orderBy: [{ order: 'asc' }, { titleAr: 'asc' }, { id: 'asc' }],
    })
    const visible = rows.filter(row =>
      row.active && row.registrationStatus === 'OPEN' &&
      !['SERVICE','ACCREDITATION'].includes(row.category) && row.credentialType !== 'SERVICE' &&
      !isGenericAllSpecializationsProgram(row) && !row.slug.startsWith('qa-full-journey-') &&
      row.slug !== 'launch-quality-diagnostic-program' && !row.titleAr.startsWith('برنامج جودة رحلة كاملة QA') &&
      !row.titleEn?.startsWith('QA Full Journey Program') &&
      (row.slug !== ACADEMIC_RESEARCHER_SLUG || isAcademicResearchIntakeOpen(row)))
    return {
      status: 'ok', truncated: visible.length > LIMIT,
      programs: visible.slice(0, LIMIT).map(row => ({ title: row.titleAr, category: row.category })),
    }
  } catch {
    return { status: 'unavailable' }
  }
}
