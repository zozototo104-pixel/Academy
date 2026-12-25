import { campusBoundActorMatches, type CampusBoundScope } from '@/lib/campus-read-binding'
import { accessUser, allowed, libraryAllowedForUser } from '@/lib/campus-access'
import { materialKey, modeOf, rights, textEdition } from '@/lib/campus-materials'
import { books, guides, sections, units } from '@/lib/campus-publications'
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

type LibraryAuthority = { kind: CampusLibraryKind; id: string; flag: string; fact: CampusLibraryItemFact; textDependent: boolean }

// Re-check only the material rows actually returned, not the full catalogue.
// The caller uses this to discard the entire read if a contributing source is
// revoked/changed while a read is in flight; raw IDs never leave this module.
async function libraryAuthorityStillCurrent(
  authorities: readonly LibraryAuthority[], programId?: string,
): Promise<boolean> {
  if (!authorities.length) return true
  const keys = authorities.map(row => materialKey(row.kind, row.id))
  const flagsMatch = async () => {
    const rows = await db.setting.findMany({ where: { key: { in: keys } }, select: { key: true, value: true } })
    const current = new Map(rows.map(row => [row.key, row.value]))
    return authorities.every(row => current.get(materialKey(row.kind, row.id)) === row.flag)
  }
  if (!await flagsMatch()) return false
  for (const kind of ['book', 'unit', 'guide'] as const) {
    const proofs = authorities.filter(row => row.kind === kind)
    if (!proofs.length) continue
    const ids = proofs.map(row => row.id)
    const scope = { id: { in: ids }, ...(programId ? { programId } : {}) }
    const select = { id: true, title: true, semester: true, program: { select: { titleAr: true } } } as const
    const rows = kind === 'book'
      ? await db.book.findMany({ where: { ...scope, AND: [books] }, select: { ...select, author: true, year: true } })
      : kind === 'unit'
        ? await db.unit.findMany({ where: { ...units, ...scope }, select })
        : await db.programStudyGuide.findMany({ where: { ...scope, AND: [guides] }, select })
    if (proofs.some(proof => {
      const row = rows.find(item => item.id === proof.id)
      return !row || row.title !== proof.fact.title || row.semester !== proof.fact.semester ||
        row.program.titleAr !== proof.fact.programTitle ||
        (kind === 'book' && ('author' in row ? row.author ?? null : null) !== proof.fact.author) ||
        (kind === 'book' && ('year' in row ? row.year ?? null : null) !== proof.fact.year)
    })) return false
    const textProofs = proofs.filter(proof => proof.textDependent)
    if (!textProofs.length) continue
    const textScope = { id: { in: textProofs.map(row => row.id) }, ...(programId ? { programId } : {}) }
    if (kind === 'unit') {
      const current = await db.unit.findMany({
        where: { ...units, ...textScope },
        select: { id: true, title: true, summary: true, content: true, objectives: true },
      })
      if (textProofs.some(proof => {
        const row = current.find(item => item.id === proof.id)
        return !row || textEdition({ title: row.title, summary: row.summary, content: row.content, objectives: row.objectives }) !== proof.flag.split(':').pop()
      })) return false
    } else if (kind === 'guide') {
      const current = await db.programStudyGuide.findMany({
        where: { ...textScope, AND: [guides] },
        select: { id: true, title: true, overview: true, objectives: true, sections: true, activities: true, discussionQuestions: true, keyTerms: true },
      })
      if (textProofs.some(proof => {
        const row = current.find(item => item.id === proof.id)
        return !row || textEdition({ title: row.title, overview: row.overview, objectives: row.objectives, sections: row.sections, activities: row.activities, discussionQuestions: row.discussionQuestions, keyTerms: row.keyTerms }) !== proof.flag.split(':').pop()
      })) return false
    }
  }
  // Re-check permissions after the material reads: never return excerpts
  // using a flag that changed during the edition verification.
  return flagsMatch()
}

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

// Compare concepts by normalized complete words, not substrings or a
// single shared word. The model supplies the topic; the official text
// must contain all its meaningful terms in one bounded excerpt. Arabic
// definite articles/attached prepositions are spelling variants, not
// evidence of an unrelated concept.
function conceptWord(word: string): string {
  return normalizeStopword(word).replace(/ى/g, 'ي').replace(/^(?:[وبفل])?ال(?=.{3})/u, '')
}
function conceptTerms(query: string): string[] {
  return [...new Set(extractLibrarySearchTerms(query).map(conceptWord).filter(Boolean))]
}
function exactLibraryTitle(query: string, title: string): boolean {
  const asked = conceptTerms(query), named = conceptTerms(title)
  return asked.length > 0 && asked.length === named.length && asked.every((term, index) => term === named[index])
}
function buildSafeExcerpts(rawSections: string[], query: string): string[] {
  const terms = conceptTerms(query)
  if (!terms.length || !rawSections.length) return []
  const wanted = new Set(terms)
  const results: string[] = []
  for (const text of rawSections) {
    if (results.length >= MAX_EXCERPTS_PER_ITEM) break
    const words = [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)]
    // A bare topic/heading is not evidence for explaining the topic.
    if (!words.some(word => !wanted.has(conceptWord(word[0])) && conceptWord(word[0]).length >= 2)) continue
    const matching = words.flatMap(word => {
      const term = conceptWord(word[0])
      return wanted.has(term) ? [{ term, start: word.index, end: word.index + word[0].length }] : []
    })
    const counts = new Map<string, number>()
    let left = 0, best: { start: number; end: number } | undefined
    for (let right = 0; right < matching.length; right++) {
      const match = matching[right]
      counts.set(match.term, (counts.get(match.term) ?? 0) + 1)
      while (left <= right && counts.size === wanted.size) {
        const first = matching[left]
        const length = match.end - first.start
        if (length <= MAX_EXCERPT_CHARS && (!best || length < best.end - best.start))
          best = { start: first.start, end: match.end }
        const count = counts.get(first.term)!
        if (count === 1) counts.delete(first.term)
        else counts.set(first.term, count - 1)
        left++
      }
    }
    if (!best) continue
    const padding = Math.floor((MAX_EXCERPT_CHARS - (best.end - best.start)) / 2)
    const start = Math.max(0, best.start - padding)
    const excerpt = text.slice(start, start + MAX_EXCERPT_CHARS).trim()
    if (excerpt && !results.includes(excerpt)) results.push(excerpt)
  }
  return results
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
  const deadline = new Date(attempt.startedAt).getTime() + durationMin * 60_000 + COMPREHENSIVE_SUBMISSION_GRACE_MS
  return !Number.isFinite(deadline) || now <= deadline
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
    const authorities: LibraryAuthority[] = []
    const addItem = (kind: CampusLibraryKind, id: string, flag: string, fact: CampusLibraryItemFact, textDependent = false) => {
      items.push(fact)
      authorities.push({ kind, id, flag, fact, textDependent })
    }
    let truncated = false
    // Metadata can be listed even when reading is restricted. Recheck current
    // actor, timed exam, entitlement and exact publication flag before any
    // separate text query; a revoked permission never authorizes a body read.
    const beforeText = async (kind: CampusLibraryKind, ids: string[], permissions: Map<string, string>): Promise<'ok' | 'exam_locked' | 'not_accessible'> => {
      const current = await accessUser()
      if (!boundActorMatches(current) || (current?.id ?? null) !== (user?.id ?? null)) return 'not_accessible'
      if (await hasActiveCampusExamLock(current)) return 'exam_locked'
      if (paid && !(boundScope ? await libraryAllowedForUser(current) : await allowed('library'))) return 'not_accessible'
      const keys = ids.map(id => materialKey(kind, id))
      const fresh = await db.setting.findMany({ where: { key: { in: keys } }, select: { key: true, value: true } })
      const flags = new Map(fresh.map(row => [row.key, row.value]))
      return keys.every(key => flags.get(key) === permissions.get(key) && rights(flags.get(key), paid).readable)
        ? 'ok' : 'not_accessible'
    }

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
          where: { AND: [books], ...(programId ? { programId } : {}) },
          select: { id: true },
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
          addItem(kind, row.id, flag, {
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
          where: { ...units, ...(programId ? { programId } : {}) },
          select: { id: true },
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
          },
          orderBy: [{ programId: 'asc' }, { semester: 'asc' }, { order: 'asc' }, { id: 'asc' }],
          take,
        })
        if (rows.length > remaining) truncated = true
        const visibleRows = rows.slice(0, remaining)
        const explainIds = mode === 'explain' && query
          ? visibleRows.filter(row => rights(permissions.get(materialKey('unit', row.id)), paid).readable).map(row => row.id)
          : []
        if (explainIds.length) {
          const gate = await beforeText('unit', explainIds, permissions)
          if (gate !== 'ok') return { status: gate }
        }
        const explainRows = explainIds.length ? await db.unit.findMany({
          where: { ...units, id: { in: explainIds }, ...(programId ? { programId } : {}) },
          select: { id: true, title: true, summary: true, content: true, objectives: true },
        }) : []
        const texts = new Map(explainRows.map(row => [row.id, row]))
        for (const row of visibleRows) {
          const flag = permissions.get(materialKey('unit', row.id))
          if (!flag) continue
          const access = rights(flag, paid)
          const body = texts.get(row.id)
          const editionAuthorized = access.readable && body && body.title === row.title &&
            flag.split(':').pop() === textEdition({
              title: body.title, summary: body.summary, content: body.content, objectives: body.objectives,
            })
          const item: CampusLibraryItemFact = {
            kind: 'unit',
            title: row.title,
            programTitle: row.program.titleAr,
            semester: row.semester ?? null,
            readable: access.readable,
            downloadable: access.downloadable,
            ...(editionAuthorized && body ? {
              excerpts: buildSafeExcerpts([body.summary ?? '', ...sections(body.objectives), ...sections(body.content)].filter(Boolean), query),
            } : {}),
          }
          addItem(kind, row.id, flag, item, Boolean(editionAuthorized))
        }
        // Authorized content search: when title matches did not fill the
        // budget, search published body content ONLY for items the caller is
        // already permitted to read AND whose current text matches the signed
        // publication edition. Never put body columns in a pre-edition WHERE
        // clause (that would act as an oracle on stale or restricted units).
        const blockedExactTitle = visibleRows.some(row => exactLibraryTitle(query, row.title) &&
          !rights(permissions.get(materialKey('unit', row.id)), paid).readable)
        if (!blockedExactTitle && searchTerms.length && rows.length < remaining && query && (mode === 'explain' || !rows.length)) {
          const seenUnitIds = new Set(rows.map((r) => r.id))
          const readableIds = permittedIds.filter((id) => {
            if (seenUnitIds.has(id)) return false
            const flag = permissions.get(materialKey('unit', id))
            return !!flag && rights(flag, paid).readable
          })
          if (readableIds.length) {
            const scanIds = readableIds.slice(0, 40)
            const gate = await beforeText('unit', scanIds, permissions)
            if (gate !== 'ok') return { status: gate }
            const contentCandidates = await db.unit.findMany({
              where: {
                ...units,
                id: { in: scanIds },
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
              addItem(kind, row.id, flag, {
                kind: 'unit',
                title: row.title,
                programTitle: row.program.titleAr,
                semester: row.semester ?? null,
                readable: access.readable,
                downloadable: access.downloadable,
                ...(mode === 'explain' ? { excerpts: hits } : {}),
              }, true)
            }
          }
        }
      } else {
        const candidates = await db.programStudyGuide.findMany({
          where: { AND: [guides], ...(programId ? { programId } : {}) },
          select: { id: true },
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
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          take,
        })
        if (rows.length > remaining) truncated = true
        const visibleRows = rows.slice(0, remaining)
        const explainIds = mode === 'explain' && query
          ? visibleRows.filter(row => rights(permissions.get(materialKey('guide', row.id)), paid).readable).map(row => row.id)
          : []
        if (explainIds.length) {
          const gate = await beforeText('guide', explainIds, permissions)
          if (gate !== 'ok') return { status: gate }
        }
        const explainRows = explainIds.length ? await db.programStudyGuide.findMany({
          where: { id: { in: explainIds }, ...(programId ? { programId } : {}), AND: [guides] },
          select: { id: true, title: true, overview: true, objectives: true, sections: true, activities: true, discussionQuestions: true, keyTerms: true },
        }) : []
        const texts = new Map(explainRows.map(row => [row.id, row]))
        for (const row of visibleRows) {
          const flag = permissions.get(materialKey('guide', row.id))
          if (!flag) continue
          const access = rights(flag, paid)
          const body = texts.get(row.id)
          const editionAuthorized = access.readable && body && body.title === row.title &&
            flag.split(':').pop() === textEdition({
              title: body.title, overview: body.overview, objectives: body.objectives, sections: body.sections,
              activities: body.activities, discussionQuestions: body.discussionQuestions, keyTerms: body.keyTerms,
            })
          const item: CampusLibraryItemFact = {
            kind: 'guide',
            title: row.title,
            programTitle: row.program.titleAr,
            semester: row.semester ?? null,
            readable: access.readable,
            downloadable: access.downloadable,
            ...(editionAuthorized && body ? {
              excerpts: buildSafeExcerpts([
                body.overview ?? '', ...sections(body.objectives), ...sections(body.keyTerms), ...sections(body.sections),
                ...sections(body.activities), ...sections(body.discussionQuestions),
              ].filter(Boolean), query),
            } : {}),
          }
          addItem(kind, row.id, flag, item, Boolean(editionAuthorized))
        }
        const blockedExactTitle = visibleRows.some(row => exactLibraryTitle(query, row.title) &&
          !rights(permissions.get(materialKey('guide', row.id)), paid).readable)
        if (!blockedExactTitle && searchTerms.length && rows.length < remaining && query && (mode === 'explain' || !rows.length)) {
          const seenGuideIds = new Set(rows.map((r) => r.id))
          const readableIds = permittedIds.filter((id) => {
            if (seenGuideIds.has(id)) return false
            const flag = permissions.get(materialKey('guide', id))
            return !!flag && rights(flag, paid).readable
          })
          if (readableIds.length) {
            const scanIds = readableIds.slice(0, 40)
            const gate = await beforeText('guide', scanIds, permissions)
            if (gate !== 'ok') return { status: gate }
            const contentCandidates = await db.programStudyGuide.findMany({
              where: {
                id: { in: scanIds },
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
              addItem(kind, row.id, flag, {
                kind: 'guide',
                title: row.title,
                programTitle: row.program.titleAr,
                semester: row.semester ?? null,
                readable: access.readable,
                downloadable: access.downloadable,
                ...(mode === 'explain' ? { excerpts: hits } : {}),
              }, true)
            }
          }
        }
      }
    }

    if (!await libraryAuthorityStillCurrent(authorities, programId)) return {status:'not_accessible'}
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
