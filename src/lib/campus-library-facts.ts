import { campusBoundActorMatches, type CampusBoundScope } from '@/lib/campus-read-binding'
import { accessUser, allowed, libraryAllowedForUser } from '@/lib/campus-access'
import { materialKey, modeOf, rights, textEdition } from '@/lib/campus-materials'
import { books, guides, sections, units } from '@/lib/campus-publications'
import { excerpts } from '@/lib/campus-reader'
import { db } from '@/lib/db'
import { isVerifiedStudent } from '@/lib/student-record-ownership'
import { COMPREHENSIVE_SUBMISSION_GRACE_MS } from './comprehensive-exam-clock'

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
  | { status: 'not_accessible' }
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
// current duration. An attempt past its window plus the official submission
// grace never locks the library.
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
  // Same official acceptance bound as the comprehensive submit route: an
  // answer may still be submitted for the submission grace after the clock.
  return now <= new Date(attempt.startedAt).getTime() + durationMin * 60_000 + COMPREHENSIVE_SUBMISSION_GRACE_MS
}

const LIBRARY_STOPWORDS = new Set([
  'اشرحلي', 'اشرح', 'فهمني', 'مثال', 'اعطيني', 'معنى', 'معني', 'مفهوم',
  'الدرس', 'درس', 'الوحدة', 'الوحده', 'وحدة', 'وحده',
  'الكتاب', 'كتاب', 'كتب', 'المكتبة', 'المكتبه', 'بالمكتبة', 'بالمكتبه',
  'الدليل', 'دليل', 'مرجع', 'مراجع', 'المادة', 'الماده', 'مادة', 'ماده',
  'ابحث', 'ابحثلي', 'وين', 'أين', 'اين', 'شو', 'ماذا', 'ما', 'هل',
  'في', 'عن', 'من', 'على', 'علي', 'ممكن', 'بدي', 'كيف',
  'لخصلي', 'لخص', 'الفرق', 'بين', 'عندكم', 'متاح', 'متاحة', 'متاحه',
  'اريد', 'أريد', 'ابي', 'أبي', 'اقرأ', 'اقرا', 'قراءة', 'قراءه',
  'البرنامج', 'برنامج', 'هذا', 'هذه', 'التي', 'الذي',
  'فيه', 'فيها', 'لها', 'له', 'معلومات', 'تفاصيل',
  'المحاضرة', 'المحاضره', 'تتكلم', 'يحكي', 'بتحكي', 'انذكر',
  'موجود', 'موجودة', 'موجوده',
  'what', 'books', 'library', 'explain', 'about', 'the', 'for',
])

function normalizeStopword(word: string): string {
  return word.toLowerCase().replace(/[أإآٱ]/g, 'ا').replace(/[ً-ْـ]/g, '').replace(/ة/g, 'ه')
}

const NORMALIZED_LIBRARY_STOPWORDS = new Set([...LIBRARY_STOPWORDS].map(normalizeStopword))

/**
 * Extracts meaningful search terms (with safe hamza variants) from a natural
 * Arabic/English library question. Returns [] for generic browse queries so
 * callers list top permitted items instead of matching the full sentence.
 */
export function extractLibrarySearchTerms(query: string): string[] {
  const words = query.normalize('NFKC').match(/[\p{L}\p{N}]{2,}/gu) ?? []
  const core: string[] = []
  const seenCore = new Set<string>()
  for (const raw of words) {
    const clean = raw.replace(/[ً-ْـ]/g, '')
    const key = normalizeStopword(clean)
    if (clean.length < 2 || NORMALIZED_LIBRARY_STOPWORDS.has(key) || seenCore.has(key)) continue
    seenCore.add(key)
    core.push(clean)
    if (core.length >= 6) break
  }

  const variants: string[] = []
  const seen = new Set<string>()
  const add = (value: string) => {
    const trimmed = value.trim()
    if (trimmed.length < 2 || seen.has(trimmed)) return
    seen.add(trimmed)
    variants.push(trimmed)
  }

  for (const term of core) {
    add(term)
    const plainHamza = term.replace(/[أإآٱ]/g, 'ا')
    add(plainHamza)
    if (plainHamza.startsWith('الا') && plainHamza.length > 3) {
      add('الإ' + plainHamza.slice(3))
      add('الأ' + plainHamza.slice(3))
    }
    if (variants.length >= 12) break
  }
  return variants.slice(0, 12)
}

export type CampusExamLockUser = {
  id: string
  email?: string | null
  role?: string | null
  emailVerifiedAt?: Date | string | null
  status?: string | null
}

// Match the official unit and semester submit routes. Keep answer assistance
// locked through their existing submission grace, but never mutate attempts.
const UNIT_EXAM_DURATION_MIN = Math.max(1, Number(process.env.AACT_UNIT_EXAM_DURATION_MIN || 60))
const STANDARD_EXAM_SUBMIT_GRACE_MS = 120_000

function standardExamWindowOpen(startedAt: Date, durationMin: number, now: number) {
  const deadline = startedAt.getTime() + durationMin * 60_000 + STANDARD_EXAM_SUBMIT_GRACE_MS
  return !Number.isFinite(deadline) || now <= deadline
}

/**
 * Returns true if the account has an active STARTED unit/program exam attempt
 * (for verified students) or a linked comprehensive exam attempt inside its
 * official frozen window (even before email verification). Throws on DB error
 * so callers fail closed.
 */
export async function hasActiveCampusExamLock(user: CampusExamLockUser | null | undefined): Promise<boolean> {
  if (!user) return false
  const verified =
    typeof user.email === 'string' && typeof user.role === 'string'
      ? isVerifiedStudent({
          id: user.id,
          email: user.email,
          role: user.role,
          emailVerifiedAt: user.emailVerifiedAt,
        })
      : false
  const [unitAttempt, programAttempts, comprehensiveAttempts] = await Promise.all([
    verified
      ? db.examAttempt.findFirst({
          where: { userId: user.id, status: 'STARTED' },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        })
      : null,
    verified
      ? db.programExamAttempt.findMany({
          where: { userId: user.id, status: 'STARTED' },
          select: { startedAt: true, createdAt: true, exam: { select: { durationMin: true } } },
        })
      : [],
    db.comprehensiveExamAttempt.findMany({
      where: { status: 'STARTED', candidate: { userId: user.id } },
      select: { startedAt: true, questionSnapshot: true, exam: { select: { durationMin: true } } },
    }),
  ])
  const now = Date.now()
  return Boolean(unitAttempt && standardExamWindowOpen(unitAttempt.createdAt, UNIT_EXAM_DURATION_MIN, now)) ||
    programAttempts.some(attempt => standardExamWindowOpen(attempt.startedAt || attempt.createdAt, attempt.exam.durationMin, now)) ||
    comprehensiveAttempts.some(attempt => comprehensiveWindowOpen(attempt, now))
}

/**
 * Official read-only library search/explain fact reader.
 * Enforces:
 * 1) Active exam lock (`exam_locked`) for verified students with a timed STARTED
 *    unit/program attempt, and for any signed-in account whose linked
 *    comprehensive candidate has a STARTED attempt inside its official window.
 * 2) Exact same publication & permission flags as `/api/campus/library`.
 * 3) Zero excerpts for unreadable (`members`-only without entitlement) items,
 *    and zero excerpts when the publication permission was issued for a
 *    different content edition than the current unit/guide text.
 * 4) Zero storage keys, URLs, or internal item IDs returned.
 */
export async function readCampusLibraryFacts(input: CampusLibraryQuery = {}, boundScope?:CampusBoundScope): Promise<CampusLibraryRead> {
  const programId = input.programId
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) {
    return { status: 'ok', mode: input.mode ?? 'search', libraryEntitled: false, items: [], truncated: false }
  }
  const mode: 'search' | 'explain' = input.mode === 'explain' ? 'explain' : 'search'
  const requestedKind = input.kind ?? 'all'
  const query = typeof input.query === 'string' ? input.query.trim().slice(0, 120) : ''

  try {
    const user = await accessUser()
    // A public library read never restores membership-only content.
    // A private read uses the same actor throughout (including paid rights).
    const boundActorMatches=(actor:Awaited<ReturnType<typeof accessUser>>)=>
      !boundScope||boundScope.kind==='public'?( !boundScope || (actor?.id??null)===boundScope.actorId ):
      boundScope.kind==='account'&&campusBoundActorMatches(boundScope,actor)
    if(!boundActorMatches(user))return {status:'not_accessible'}
    if (await hasActiveCampusExamLock(user)) {
      return { status: 'exam_locked' }
    }

    const paid = boundScope?boundScope.kind==='account'&&await libraryAllowedForUser(user):await allowed('library')
    const kinds: CampusLibraryKind[] =
      requestedKind === 'all' ? ['book', 'unit', 'guide'] : [requestedKind]
    const searchTerms = extractLibrarySearchTerms(query)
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
              ...(searchTerms.length
                ? [{
                    OR: searchTerms.flatMap((term) => {
                      const keyword = { contains: term, mode: 'insensitive' as const }
                      return [{ title: keyword }, { author: keyword }, { titleEn: keyword }, { program: { titleAr: keyword } }]
                    }),
                  }]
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
            ...(searchTerms.length
              ? {
                  OR: searchTerms.flatMap((term) => {
                    const keyword = { contains: term, mode: 'insensitive' as const }
                    return [{ title: keyword }, { program: { titleAr: keyword } }]
                  }),
                }
              : {}),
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
          const bodySections = [
            'summary' in row && typeof row.summary === 'string' ? row.summary : '',
            ...sections('objectives' in row && typeof row.objectives === 'string' ? row.objectives : null),
            ...sections('content' in row && typeof row.content === 'string' ? row.content : null),
          ].filter(Boolean)
          const item: CampusLibraryItemFact = {
            kind: 'unit',
            title: row.title,
            programTitle: row.program.titleAr,
            semester: row.semester ?? null,
            readable: access.readable,
            downloadable: access.downloadable,
            ...(mode === 'explain' && query && access.readable && editionAuthorized
              ? {
                  excerpts: buildSafeExcerpts(bodySections, query),
                }
              : {}),
          }
          items.push(item)
        }
        // Authorized content search: when title matches did not fill the
        // budget, search published body content ONLY for items the caller is
        // already permitted to read AND whose current text matches the signed
        // publication edition. Never put body columns in a pre-edition WHERE
        // clause (that would act as an oracle on stale or restricted units).
        if (searchTerms.length && rows.length < remaining && query) {
          const seenUnitIds = new Set(rows.map((r) => r.id))
          const readableIds = permittedIds.filter((id) => {
            if (seenUnitIds.has(id)) return false
            const flag = permissions.get(materialKey('unit', id))
            return !!flag && rights(flag, paid).readable
          })
          if (readableIds.length) {
            const contentCandidates = await db.unit.findMany({
              where: {
                ...units,
                id: { in: readableIds.slice(0, 40) },
                ...(programId ? { programId } : {}),
              },
              select: {
                id: true,
                title: true,
                semester: true,
                summary: true,
                objectives: true,
                content: true,
                program: { select: { titleAr: true } },
              },
              orderBy: [{ programId: 'asc' }, { semester: 'asc' }, { order: 'asc' }, { id: 'asc' }],
              take: 40,
            })
            for (const row of contentCandidates) {
              if (items.length >= RESULT_LIMIT) {
                truncated = true
                break
              }
              const flag = permissions.get(materialKey('unit', row.id))
              if (!flag) continue
              const access = rights(flag, paid)
              if (!access.readable) continue
              const editionAuthorized =
                flag.split(':').pop() ===
                textEdition({
                  title: row.title,
                  summary: row.summary,
                  content: row.content,
                  objectives: row.objectives,
                })
              if (!editionAuthorized) continue
              const bodySections = [
                typeof row.summary === 'string' ? row.summary : '',
                ...sections(typeof row.objectives === 'string' ? row.objectives : null),
                ...sections(typeof row.content === 'string' ? row.content : null),
              ].filter(Boolean)
              const hits = buildSafeExcerpts(bodySections, query)
              if (!hits.length) continue
              items.push({
                kind: 'unit',
                title: row.title,
                programTitle: row.program.titleAr,
                semester: row.semester ?? null,
                readable: access.readable,
                downloadable: access.downloadable,
                ...(mode === 'explain' ? { excerpts: hits } : {}),
              })
            }
          }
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
              ...(searchTerms.length
                ? [{
                    OR: searchTerms.flatMap((term) => {
                      const keyword = { contains: term, mode: 'insensitive' as const }
                      return [{ title: keyword }, { program: { titleAr: keyword } }]
                    }),
                  }]
                : []),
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
          const bodySections = [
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
          ].filter(Boolean)
          const item: CampusLibraryItemFact = {
            kind: 'guide',
            title: row.title,
            programTitle: row.program.titleAr,
            semester: row.semester ?? null,
            readable: access.readable,
            downloadable: access.downloadable,
            ...(mode === 'explain' && query && access.readable && editionAuthorized
              ? {
                  excerpts: buildSafeExcerpts(bodySections, query),
                }
              : {}),
          }
          items.push(item)
        }
        if (searchTerms.length && rows.length < remaining && query) {
          const seenGuideIds = new Set(rows.map((r) => r.id))
          const readableIds = permittedIds.filter((id) => {
            if (seenGuideIds.has(id)) return false
            const flag = permissions.get(materialKey('guide', id))
            return !!flag && rights(flag, paid).readable
          })
          if (readableIds.length) {
            const contentCandidates = await db.programStudyGuide.findMany({
              where: {
                id: { in: readableIds.slice(0, 40) },
                ...(programId ? { programId } : {}),
                AND: [guides],
              },
              select: {
                id: true,
                title: true,
                semester: true,
                overview: true,
                objectives: true,
                sections: true,
                activities: true,
                discussionQuestions: true,
                keyTerms: true,
                program: { select: { titleAr: true } },
              },
              orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
              take: 40,
            })
            for (const row of contentCandidates) {
              if (items.length >= RESULT_LIMIT) {
                truncated = true
                break
              }
              const flag = permissions.get(materialKey('guide', row.id))
              if (!flag) continue
              const access = rights(flag, paid)
              if (!access.readable) continue
              const editionAuthorized =
                flag.split(':').pop() ===
                textEdition({
                  title: row.title,
                  overview: row.overview,
                  objectives: row.objectives,
                  sections: row.sections,
                  activities: row.activities,
                  discussionQuestions: row.discussionQuestions,
                  keyTerms: row.keyTerms,
                })
              if (!editionAuthorized) continue
              const bodySections = [
                typeof row.overview === 'string' ? row.overview : '',
                ...sections(typeof row.objectives === 'string' ? row.objectives : null),
                ...sections(typeof row.keyTerms === 'string' ? row.keyTerms : null),
                ...sections(typeof row.sections === 'string' ? row.sections : null),
                ...sections(typeof row.activities === 'string' ? row.activities : null),
                ...sections(typeof row.discussionQuestions === 'string' ? row.discussionQuestions : null),
              ].filter(Boolean)
              const hits = buildSafeExcerpts(bodySections, query)
              if (!hits.length) continue
              items.push({
                kind: 'guide',
                title: row.title,
                programTitle: row.program.titleAr,
                semester: row.semester ?? null,
                readable: access.readable,
                downloadable: access.downloadable,
                ...(mode === 'explain' ? { excerpts: hits } : {}),
              })
            }
          }
        }
      }
    }

    if(boundScope){
      const current=await accessUser()
      if(!boundActorMatches(current))return {status:'not_accessible'}
      // Exam start or loss of library entitlement during material reads
      // must not expose the earlier result.
      if(await hasActiveCampusExamLock(current))return {status:'exam_locked'}
      if(paid&&!await libraryAllowedForUser(current))return {status:'not_accessible'}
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

export async function verifyCampusLibraryRead(
  snapshot: string,
  options: CampusLibraryQuery = {},
  boundScope?: CampusBoundScope,
): Promise<'ok' | 'exam_locked' | 'denied' | 'changed' | 'unavailable'> {
  const fresh = await readCampusLibraryFacts(options, boundScope)
  if (fresh.status === 'exam_locked') return 'exam_locked'
  if (fresh.status === 'not_accessible') return 'denied'
  if (fresh.status !== 'ok') return 'unavailable'
  return JSON.stringify(fresh.items) === snapshot ? 'ok' : 'changed'
}
