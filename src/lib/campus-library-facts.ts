import { accessUser, allowed } from '@/lib/campus-access'
import { materialKey, modeOf, rights, textEdition } from '@/lib/campus-materials'
import { books, guides, sections, units } from '@/lib/campus-publications'
import { excerpts } from '@/lib/campus-reader'
import { db } from '@/lib/db'
import { isVerifiedStudent } from '@/lib/student-record-ownership'

const RESULT_LIMIT = 8
const MAX_EXCERPTS_PER_ITEM = 2
const MAX_EXCERPT_CHARS = 320

export type CampusLibraryKind = 'book' | 'unit' | 'guide'
export type CampusLibraryQuery = {
  query?: string
  kind?: CampusLibraryKind | 'all'
  programId?: string
  mode?: 'search' | 'explain'
}

export type CampusLibraryItemFact = Readonly<{
  kind: CampusLibraryKind
  title: string
  programTitle: string
  semester: number | null
  author?: string | null
  year?: string | null
  readable: boolean
  downloadable: boolean
  excerpts?: string[]
}>

export type CampusLibraryRead =
  | {
      status: 'ok'
      mode: 'search' | 'explain'
      libraryEntitled: boolean
      items: CampusLibraryItemFact[]
      truncated: boolean
    }
  | { status: 'exam_locked' }
  | { status: 'unavailable' }

async function loadPermittedIds(kind: CampusLibraryKind): Promise<Map<string, string>> {
  const keyPrefix = kind === 'book' ? 'CAMPUS_READ_' : 'CAMPUS_' + kind.toUpperCase() + '_'
  const flags = await db.setting.findMany({
    where: { key: { startsWith: keyPrefix }, value: { not: '' } },
    select: { key: true, value: true },
  })
  const permissions = new Map<string, string>()
  for (const row of flags) {
    if (modeOf(row.value) !== 'private') permissions.set(row.key, row.value)
  }
  return permissions
}

function buildSafeExcerpts(rawSections: string[], query: string): string[] {
  if (!query || !rawSections.length) return []
  const pages = rawSections.map((text, index) => ({ page: index + 1, text }))
  return excerpts(pages, query)
    .slice(0, MAX_EXCERPTS_PER_ITEM)
    .map((hit) => hit.text.trim().slice(0, MAX_EXCERPT_CHARS))
    .filter(Boolean)
}

// Official comprehensive window: terms frozen in the attempt snapshot at
// start (same bounds as parseComprehensiveAttemptTerms), else the exam's
// current duration. An attempt past its window never locks the library.
function comprehensiveWindowOpen(
  attempt: { startedAt: Date; questionSnapshot: string | null; exam: { durationMin: number } },
  now: number,
): boolean {
  let durationMin = attempt.exam.durationMin
  try {
    const saved = JSON.parse(attempt.questionSnapshot || '')
    if (
      saved &&
      !Array.isArray(saved) &&
      Array.isArray(saved.questions) &&
      Number.isSafeInteger(saved.durationMin) &&
      saved.durationMin >= 10 &&
      saved.durationMin <= 480
    ) {
      durationMin = saved.durationMin
    }
  } catch {
    // Unreadable snapshot keeps the exam duration, as the official route does.
  }
  return now < new Date(attempt.startedAt).getTime() + durationMin * 60_000
}

/**
 * Official read-only library search/explain fact reader.
 * Enforces:
 * 1) Active exam lock (`exam_locked`) for verified students with any STARTED
 *    unit/program attempt, and for any signed-in account whose linked
 *    comprehensive candidate has a STARTED attempt inside its official window.
 * 2) Exact same publication & permission flags as `/api/campus/library`.
 * 3) Zero excerpts for unreadable (`members`-only without entitlement) items,
 *    and zero excerpts when the publication permission was issued for a
 *    different content edition than the current unit/guide text.
 * 4) Zero storage keys, URLs, or internal item IDs returned.
 */
export async function readCampusLibraryFacts(input: CampusLibraryQuery = {}): Promise<CampusLibraryRead> {
  const programId = input.programId
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) {
    return { status: 'ok', mode: input.mode ?? 'search', libraryEntitled: false, items: [], truncated: false }
  }
  const mode: 'search' | 'explain' = input.mode === 'explain' ? 'explain' : 'search'
  const requestedKind = input.kind ?? 'all'
  const query = typeof input.query === 'string' ? input.query.trim().slice(0, 120) : ''

  try {
    const user = await accessUser()
    if (user) {
      const verified = isVerifiedStudent(user)
      const [activeUnitExam, activeProgramExam, comprehensiveAttempts] = await Promise.all([
        verified
          ? db.examAttempt.findFirst({ where: { userId: user.id, status: 'STARTED' }, select: { id: true } })
          : null,
        verified
          ? db.programExamAttempt.findFirst({ where: { userId: user.id, status: 'STARTED' }, select: { id: true } })
          : null,
        db.comprehensiveExamAttempt.findMany({
          where: { status: 'STARTED', candidate: { userId: user.id } },
          select: { startedAt: true, questionSnapshot: true, exam: { select: { durationMin: true } } },
        }),
      ])
      if (
        activeUnitExam ||
        activeProgramExam ||
        comprehensiveAttempts.some((attempt) => comprehensiveWindowOpen(attempt, Date.now()))
      ) {
        return { status: 'exam_locked' }
      }
    }

    const paid = await allowed('library')
    const kinds: CampusLibraryKind[] =
      requestedKind === 'all' ? ['book', 'unit', 'guide'] : [requestedKind]
    const keyword = query ? { contains: query, mode: 'insensitive' as const } : undefined
    const items: CampusLibraryItemFact[] = []
    let truncated = false

    for (const kind of kinds) {
      if (items.length >= RESULT_LIMIT) {
        truncated = true
        break
      }
      const permissions = await loadPermittedIds(kind)
      if (!permissions.size) continue

      const remaining = RESULT_LIMIT - items.length
      const take = remaining + 1

      if (kind === 'book') {
        const candidates = await db.book.findMany({
          where: books,
          select: { id: true, programId: true },
        })
        const permittedIds = candidates
          .filter((row) => permissions.has(materialKey('book', row.id)))
          .map((row) => row.id)
        if (!permittedIds.length) continue

        const rows = await db.book.findMany({
          where: {
            id: { in: permittedIds },
            ...(programId ? { programId } : {}),
            AND: [
              books,
              ...(keyword
                ? [{ OR: [{ title: keyword }, { author: keyword }, { titleEn: keyword }, { program: { titleAr: keyword } }] }]
                : []),
            ],
          },
          select: {
            id: true,
            title: true,
            author: true,
            year: true,
            semester: true,
            program: { select: { titleAr: true } },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          take,
        })
        if (rows.length > remaining) truncated = true
        for (const row of rows.slice(0, remaining)) {
          const flag = permissions.get(materialKey('book', row.id))
          if (!flag) continue
          const access = rights(flag, paid)
          items.push({
            kind: 'book',
            title: row.title,
            programTitle: row.program.titleAr,
            semester: row.semester ?? null,
            author: row.author ?? null,
            year: row.year ?? null,
            readable: access.readable,
            downloadable: access.downloadable,
          })
        }
      } else if (kind === 'unit') {
        const candidates = await db.unit.findMany({
          where: units,
          select: { id: true, programId: true },
        })
        const permittedIds = candidates
          .filter((row) => permissions.has(materialKey('unit', row.id)))
          .map((row) => row.id)
        if (!permittedIds.length) continue

        const rows = await db.unit.findMany({
          where: {
            ...units,
            id: { in: permittedIds },
            ...(programId ? { programId } : {}),
            ...(keyword ? { OR: [{ title: keyword }, { program: { titleAr: keyword } }] } : {}),
          },
          select: {
            id: true,
            title: true,
            semester: true,
            program: { select: { titleAr: true } },
            ...(mode === 'explain' && query
              ? { summary: true, objectives: true, content: true }
              : {}),
          },
          orderBy: [{ programId: 'asc' }, { semester: 'asc' }, { order: 'asc' }, { id: 'asc' }],
          take,
        })
        if (rows.length > remaining) truncated = true
        for (const row of rows.slice(0, remaining)) {
          const flag = permissions.get(materialKey('unit', row.id))
          if (!flag) continue
          const access = rights(flag, paid)
          // Same current-edition guard as the official library read route:
          // a permission issued for older text never releases excerpts.
          const editionAuthorized =
            'summary' in row &&
            flag.split(':').pop() ===
              textEdition({
                title: row.title,
                summary: row.summary,
                content: 'content' in row ? row.content : null,
                objectives: 'objectives' in row ? row.objectives : null,
              })
          const item: CampusLibraryItemFact = {
            kind: 'unit',
            title: row.title,
            programTitle: row.program.titleAr,
            semester: row.semester ?? null,
            readable: access.readable,
            downloadable: access.downloadable,
            ...(mode === 'explain' && query && access.readable && editionAuthorized
              ? {
                  excerpts: buildSafeExcerpts(
                    [
                      row.title,
                      'summary' in row && typeof row.summary === 'string' ? row.summary : '',
                      ...sections('objectives' in row && typeof row.objectives === 'string' ? row.objectives : null),
                      ...sections('content' in row && typeof row.content === 'string' ? row.content : null),
                    ].filter(Boolean),
                    query,
                  ),
                }
              : {}),
          }
          items.push(item)
        }
      } else {
        const candidates = await db.programStudyGuide.findMany({
          where: guides,
          select: { id: true, programId: true },
        })
        const permittedIds = candidates
          .filter((row) => permissions.has(materialKey('guide', row.id)))
          .map((row) => row.id)
        if (!permittedIds.length) continue

        const rows = await db.programStudyGuide.findMany({
          where: {
            id: { in: permittedIds },
            ...(programId ? { programId } : {}),
            AND: [
              guides,
              ...(keyword ? [{ OR: [{ title: keyword }, { program: { titleAr: keyword } }] }] : []),
            ],
          },
          select: {
            id: true,
            title: true,
            semester: true,
            program: { select: { titleAr: true } },
            ...(mode === 'explain' && query
              ? {
                  overview: true,
                  objectives: true,
                  sections: true,
                  activities: true,
                  discussionQuestions: true,
                  keyTerms: true,
                }
              : {}),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          take,
        })
        if (rows.length > remaining) truncated = true
        for (const row of rows.slice(0, remaining)) {
          const flag = permissions.get(materialKey('guide', row.id))
          if (!flag) continue
          const access = rights(flag, paid)
          const editionAuthorized =
            'overview' in row &&
            flag.split(':').pop() ===
              textEdition({
                title: row.title,
                overview: row.overview,
                objectives: 'objectives' in row ? row.objectives : null,
                sections: 'sections' in row ? row.sections : null,
                activities: 'activities' in row ? row.activities : null,
                discussionQuestions: 'discussionQuestions' in row ? row.discussionQuestions : null,
                keyTerms: 'keyTerms' in row ? row.keyTerms : null,
              })
          const item: CampusLibraryItemFact = {
            kind: 'guide',
            title: row.title,
            programTitle: row.program.titleAr,
            semester: row.semester ?? null,
            readable: access.readable,
            downloadable: access.downloadable,
            ...(mode === 'explain' && query && access.readable && editionAuthorized
              ? {
                  excerpts: buildSafeExcerpts(
                    [
                      row.title,
                      'overview' in row && typeof row.overview === 'string' ? row.overview : '',
                      ...sections('objectives' in row && typeof row.objectives === 'string' ? row.objectives : null),
                      ...sections('keyTerms' in row && typeof row.keyTerms === 'string' ? row.keyTerms : null),
                      ...sections('sections' in row && typeof row.sections === 'string' ? row.sections : null),
                      ...sections('activities' in row && typeof row.activities === 'string' ? row.activities : null),
                      ...sections(
                        'discussionQuestions' in row && typeof row.discussionQuestions === 'string'
                          ? row.discussionQuestions
                          : null,
                      ),
                    ].filter(Boolean),
                    query,
                  ),
                }
              : {}),
          }
          items.push(item)
        }
      }
    }

    return {
      status: 'ok',
      mode,
      libraryEntitled: paid,
      items,
      truncated,
    }
  } catch {
    return { status: 'unavailable' }
  }
}
