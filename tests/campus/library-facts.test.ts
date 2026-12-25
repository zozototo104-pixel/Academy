import { expect, test } from 'bun:test'

test('campus library facts enforce active exam lock, publication flags, entitlement gating, and safe excerpts', () => {
  const result = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    import { createHash } from 'node:crypto'

    const hash = (s: string) => createHash('sha256').update(s).digest('hex')
    // Same current-edition fingerprint as campus-materials textEdition.
    const textEdition = (row: any) =>
      hash(JSON.stringify(Object.entries(row).sort(([a], [b]) => a.localeCompare(b))))
    let actor: any = { id: 'stu-1', email: 'stu@example.test', status: 'ACTIVE', role: 'STUDENT', emailVerifiedAt: new Date() }
    process.env.AACT_UNIT_EXAM_DURATION_MIN = '60'
    let hasActiveExam = false
    let unitStartedAt = new Date()
    let programAttempts: any[] = []
    let libraryPaid = false, lockDuringRead=false, revokeMembership=false
    let failDb = false
    const textQueries: { kind: string; ids: string[] }[] = []
    let editionAuthorized = true
    let comprehensive: any[] = []
    const dummyHash = 'a'.repeat(64)
    const unitText = {
      title: 'وحدة التخطيط الاستراتيجي',
      summary: 'يشرح هذا الفصل مفهوم التخطيط الاستراتيجي وتحديد الأهداف.',
      content: '[]',
      objectives: '[]',
    }
    const guideText = {
      title: 'دليل التخطيط الاستراتيجي',
      overview: 'نظرة عامة على التخطيط الاستراتيجي وتحديد الأهداف.',
      objectives: '[]',
      sections: '[]',
      activities: '[]',
      discussionQuestions: '[]',
      keyTerms: '[]',
    }

    mock.module('@/lib/campus-access', () => ({
      accessUser: async () => actor,
      allowed: async () => libraryPaid,
      libraryAllowedForUser:async user=>user?.id===actor?.id&&libraryPaid,
      bookKey: (id: string) => 'CAMPUS_READ_' + hash(id),
      edition: () => dummyHash,
      hash,
      sourceSelect: {},
    }))
    mock.module('@/lib/db', () => ({
      db: {
        examAttempt: { findFirst: async () => (hasActiveExam ? { id: 'ex-1', createdAt: unitStartedAt } : null) },
        programExamAttempt: { findFirst: async () => programAttempts[0] ?? null, findMany: async () => programAttempts },
        comprehensiveExamAttempt: {
          findMany: async (args: any) => {
            assert.equal(args.where.status, 'STARTED')
            // Candidate link scopes the lock to the signed-in account only.
            return comprehensive.filter((row) => row.candidateUserId === args.where.candidate.userId)
          },
        },
        setting: {
          findMany: async (args: any) => {
            if (failDb) throw new Error('private db failure')
            if(lockDuringRead){hasActiveExam=true;unitStartedAt=new Date()}
            if(revokeMembership)libraryPaid=false
            const prefix = args.where.key.startsWith
            if (Array.isArray(args.where.key.in)) {
              const rows = [
                { key: 'CAMPUS_READ_' + hash('book-public'), value: 'read:' + dummyHash },
                { key: 'CAMPUS_READ_' + hash('book-private'), value: 'private:' + dummyHash },
                { key: 'CAMPUS_UNIT_' + hash('unit-members'), value: 'members:' + (editionAuthorized ? textEdition(unitText) : dummyHash) },
                { key: 'CAMPUS_GUIDE_' + hash('guide-members'), value: 'members:' + (editionAuthorized ? textEdition(guideText) : dummyHash) },
              ]
              return rows.filter(row => args.where.key.in.includes(row.key))
            }
            if (prefix === 'CAMPUS_READ_') {
              return [
                { key: 'CAMPUS_READ_' + hash('book-public'), value: 'read:' + dummyHash },
                { key: 'CAMPUS_READ_' + hash('book-private'), value: 'private:' + dummyHash },
              ]
            }
            if (prefix === 'CAMPUS_UNIT_') {
              return [
                {
                  key: 'CAMPUS_UNIT_' + hash('unit-members'),
                  value: 'members:' + (editionAuthorized ? textEdition(unitText) : dummyHash),
                },
              ]
            }
            if (prefix === 'CAMPUS_GUIDE_') {
              return [
                {
                  key: 'CAMPUS_GUIDE_' + hash('guide-members'),
                  value: 'members:' + (editionAuthorized ? textEdition(guideText) : dummyHash),
                },
              ]
            }
            return []
          },
        },
        book: {
          findMany: async (args: any) => {
            if (!args.select?.title) {
              return [
                { id: 'book-public', programId: 'prog-1' },
                { id: 'book-private', programId: 'prog-1' },
              ]
            }
            return [
              {
                id: 'book-public',
                title: 'كتاب الإدارة الحديثة',
                author: 'د. أحمد',
                year: '2025',
                semester: 1,
                program: { titleAr: 'برنامج الإدارة' },
              },
            ]
          },
        },
        unit: {
          findMany: async (args: any) => {
            if (!args.select?.title) return [{ id: 'unit-members', programId: 'prog-1' }]
            if (args.select?.content) {
              assert.ok(Array.isArray(args.where?.id?.in))
              textQueries.push({kind: "unit", ids: args.where.id.in})
            }
            return [
              {
                id: 'unit-members',
                title: unitText.title,
                semester: 1,
                program: { titleAr: 'برنامج الإدارة' },
                summary: unitText.summary,
                objectives: unitText.objectives,
                content: unitText.content,
              },
            ].map(row => Object.fromEntries(Object.entries(row).filter(([key]) => args.select[key])))
          },
        },
        programStudyGuide: {
          findMany: async (args: any) => {
            if (!args.select?.title) return [{ id: 'guide-members', programId: 'prog-1' }]
            if (args.select?.overview) {
              assert.ok(Array.isArray(args.where?.id?.in))
              textQueries.push({kind: "guide", ids: args.where.id.in})
            }
            return [
              {
                id: 'guide-members',
                title: guideText.title,
                semester: 1,
                program: { titleAr: 'برنامج الإدارة' },
                overview: guideText.overview,
                objectives: guideText.objectives,
                sections: guideText.sections,
                activities: guideText.activities,
                discussionQuestions: guideText.discussionQuestions,
                keyTerms: guideText.keyTerms,
              },
            ].map(row => Object.fromEntries(Object.entries(row).filter(([key]) => args.select[key])))
          },
        },
      },
    }))

    const { readCampusLibraryFacts } = await import('./src/lib/campus-library-facts.ts')

    // 1. Active exam locks library search & explain completely.
    hasActiveExam = true
    assert.deepEqual(await readCampusLibraryFacts({ query: 'التخطيط', mode: 'explain' }), { status: 'exam_locked' })

    // A persisted STARTED status must not strand a finished student.
    unitStartedAt = new Date(Date.now() - 63 * 60_000)
    assert.equal((await readCampusLibraryFacts({ query: 'التخطيط', mode: 'explain' })).status, 'ok')
    const old = new Date(Date.now() - 63 * 60_000)
    const nearing = new Date(Date.now() - 61 * 60_000)
    programAttempts = [{ startedAt: null, createdAt: old, exam: { durationMin: 60 } }]
    assert.equal((await readCampusLibraryFacts({ query: 'التخطيط', mode: 'explain' })).status, 'ok')
    programAttempts.push({ startedAt: nearing, createdAt: nearing, exam: { durationMin: 60 } })
    assert.deepEqual(await readCampusLibraryFacts({ query: 'التخطيط', mode: 'explain' }), { status: 'exam_locked' })
    programAttempts = []

    // 2. Without library entitlement: public book is readable, members unit is unreadable with NO excerpts.
    hasActiveExam = false
    libraryPaid = false
    textQueries.length = 0
    const freeRes = await readCampusLibraryFacts({ query: 'التخطيط', kind: 'all', mode: 'explain' })
    assert.equal(freeRes.status, 'ok')
    assert.equal(freeRes.libraryEntitled, false)
    assert.deepEqual(textQueries, [], 'restricted text must not be selected by SQL')
    const book = freeRes.items.find(i => i.kind === 'book')
    const unit = freeRes.items.find(i => i.kind === 'unit')
    assert.equal(book?.readable, true)
    assert.equal(unit?.readable, false)
    assert.equal(unit?.excerpts, undefined)
    assert.ok(!JSON.stringify(freeRes).includes('book-private'))
    assert.ok(!JSON.stringify(freeRes).includes('unit-members'))
    assert.ok(!JSON.stringify(freeRes).includes('تحديد الأهداف'))

    // 3. With entitlement and a permission for the current edition: explain
    // returns bounded safe excerpts for the unit and the guide.
    libraryPaid = true
    for (const query of ['', 'التخطيط']) {
      textQueries.length = 0
      const metadata = await readCampusLibraryFacts({ query, kind: 'all', mode: 'search' })
      assert.equal(metadata.status, 'ok')
      assert.deepEqual(textQueries, [], 'browse and title search select metadata only, even for members')
      assert.ok(metadata.items.every(item => item.excerpts === undefined))
    }
    textQueries.length = 0
    const paidRes = await readCampusLibraryFacts({ query: 'التخطيط', kind: 'unit', mode: 'explain' })
    assert.equal(paidRes.status, 'ok')
    assert.equal(paidRes.libraryEntitled, true)
    assert.equal(paidRes.items[0].readable, true)
    assert.ok(paidRes.items[0].excerpts && paidRes.items[0].excerpts.length >= 1)
    assert.ok(paidRes.items[0].excerpts![0].includes('التخطيط'))
    const guideRes = await readCampusLibraryFacts({ query: 'التخطيط', kind: 'guide', mode: 'explain' })
    assert.equal(guideRes.status, 'ok')
    assert.ok(guideRes.items[0].excerpts && guideRes.items[0].excerpts.length >= 1)
    assert.ok(textQueries.length >= 4)
    assert.ok(textQueries.every(q => q.ids.length === 1 && q.ids[0] === q.kind + '-members'))

    const account={kind:'account',actorId:'stu-1',role:'STUDENT',enrollmentIds:[],admissionIds:[]}
    const boundPaid=await readCampusLibraryFacts({query:'التخطيط',kind:'unit',mode:'explain'},account)
    assert.equal(boundPaid.status,'ok');assert.ok(boundPaid.items[0].excerpts?.length)
    textQueries.length = 0
    const publicOnly=await readCampusLibraryFacts({query:'التخطيط',kind:'unit',mode:'explain'},{...account,kind:'public'})
    assert.equal(publicOnly.items[0].excerpts,undefined);assert.equal(publicOnly.libraryEntitled,false)
    assert.deepEqual(textQueries, [], 'public scope must not inherit member text access')
    assert.deepEqual(await readCampusLibraryFacts({query:'التخطيط'}, {...account,actorId:'other'}),{status:'not_accessible'})
    lockDuringRead=true
    assert.deepEqual(await readCampusLibraryFacts({query:'التخطيط',kind:'unit',mode:'explain'},account),{status:'exam_locked'})
    assert.deepEqual(textQueries, [], 'exam starts before body query')
    lockDuringRead=false;hasActiveExam=false
    revokeMembership=true
    assert.deepEqual(await readCampusLibraryFacts({query:'التخطيط',kind:'unit',mode:'explain'},account),{status:'not_accessible'})
    assert.deepEqual(textQueries, [], 'membership revoked before body query')
    revokeMembership=false;libraryPaid=true
    // 4. A permission issued for an older edition releases no text at all,
    // even with entitlement: title listing only, never excerpts.
    editionAuthorized = false
    const staleUnit = await readCampusLibraryFacts({ query: 'التخطيط', kind: 'unit', mode: 'explain' })
    assert.equal(staleUnit.status, 'ok')
    assert.equal(staleUnit.items[0].excerpts, undefined)
    assert.ok(!JSON.stringify(staleUnit).includes('تحديد الأهداف'))
    const staleGuide = await readCampusLibraryFacts({ query: 'التخطيط', kind: 'guide', mode: 'explain' })
    assert.equal(staleGuide.status, 'ok')
    assert.equal(staleGuide.items[0].excerpts, undefined)
    assert.ok(!JSON.stringify(staleGuide).includes('تحديد الأهداف'))
    editionAuthorized = true

    // 5. A comprehensive attempt inside its official window locks search and
    // explain for the linked account, even before email verification.
    const snapshot = JSON.stringify({ questions: [{}], durationMin: 120, passScore: 60 })
    comprehensive = [{
      candidateUserId: 'stu-1',
      startedAt: new Date(Date.now() - 30 * 60_000),
      questionSnapshot: snapshot,
      exam: { durationMin: 120 },
    }]
    assert.deepEqual(await readCampusLibraryFacts({ query: 'التخطيط', mode: 'explain' }), { status: 'exam_locked' })
    assert.deepEqual(await readCampusLibraryFacts({ query: 'التخطيط', mode: 'search' }), { status: 'exam_locked' })
    actor = { ...actor, emailVerifiedAt: null }
    assert.deepEqual(await readCampusLibraryFacts({ query: 'التخطيط', mode: 'explain' }), { status: 'exam_locked' })
    actor = { ...actor, emailVerifiedAt: new Date() }

    // 6. Past the frozen window the lock ends; another account's attempt
    // never locks this account.
    comprehensive = [{
      candidateUserId: 'stu-1',
      startedAt: new Date(Date.now() - 121 * 60_000),
      questionSnapshot: snapshot,
      exam: { durationMin: 120 },
    }]
    assert.equal((await readCampusLibraryFacts({ query: 'التخطيط', kind: 'unit', mode: 'explain' })).status, 'ok')
    comprehensive = [{
      candidateUserId: 'someone-else',
      startedAt: new Date(),
      questionSnapshot: snapshot,
      exam: { durationMin: 120 },
    }]
    assert.equal((await readCampusLibraryFacts({ query: 'التخطيط', kind: 'unit', mode: 'explain' })).status, 'ok')
    comprehensive = []

    // 7. DB failure returns unavailable, never text.
    failDb = true
    assert.deepEqual(await readCampusLibraryFacts({ query: 'كتاب' }), { status: 'unavailable' })
  `], { cwd: process.cwd(), stderr: 'pipe' } as any)
  expect({ exit: result.exitCode, error: result.stderr.toString() }).toEqual({ exit: 0, error: '' })
})

test('extractLibrarySearchTerms and findCampusLesson handle natural Arabic queries, hamza variants, exam locks, and edition checks', () => {
  const result = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    import { createHash } from 'node:crypto'

    const hash = (s: string) => createHash('sha256').update(s).digest('hex')
    const textEdition = (row: any) =>
      hash(JSON.stringify(Object.entries(row).sort(([a], [b]) => a.localeCompare(b))))
    const dummyHash = 'b'.repeat(64)

    let actor: any = { id: 'stu-2', email: 'stu2@example.test', status: 'ACTIVE', role: 'STUDENT', emailVerifiedAt: new Date() }
    let hasActiveUnitExam = false
    let comprehensive: any[] = []
    let failLock = false
    let editionAuthorized = true
    const capturedBookWheres: any[] = []
    const capturedUnitWheres: any[] = []

    const activeLearningUnit = {
      id: 'unit-active',
      title: 'التعلم النشط',
      summary: 'يشرح التعلم النشط خطوات إشراك المتعلم.',
      content: '[]',
      objectives: '[]',
      semester: 1,
      program: { titleAr: 'برنامج الإدارة' },
    }
    const mgmtBook = {
      id: 'book-mgmt',
      title: 'الإدارة الاستراتيجية',
      author: 'د. سليم',
      year: '2026',
      semester: 1,
      program: { titleAr: 'برنامج الإدارة' },
    }

    mock.module('@/lib/campus-access', () => ({
      accessUser: async () => actor,
      allowed: async () => true,
      libraryAllowedForUser:async user=>user?.id===actor?.id,
      bookKey: (id: string) => 'CAMPUS_READ_' + hash(id),
      edition: () => dummyHash,
      hash,
      sourceSelect: {},
    }))
    mock.module('@/lib/db', () => ({
      db: {
        examAttempt: {
          findFirst: async () => {
            if (failLock) throw new Error('lock db down')
            return hasActiveUnitExam ? { id: 'ex-2', createdAt: new Date() } : null
          },
        },
        programExamAttempt: { findFirst: async () => null, findMany: async () => [] },
        comprehensiveExamAttempt: {
          findMany: async (args: any) => comprehensive.filter((r) => r.candidateUserId === args.where.candidate.userId),
        },
        setting: {
          findMany: async () => [
            { key: 'CAMPUS_READ_' + hash('book-mgmt'), value: 'read:' + dummyHash },
            {
              key: 'CAMPUS_UNIT_' + hash('unit-active'),
              value: 'read:' + (editionAuthorized
                ? textEdition({
                    title: activeLearningUnit.title,
                    summary: activeLearningUnit.summary,
                    content: activeLearningUnit.content,
                    objectives: activeLearningUnit.objectives,
                  })
                : dummyHash),
            },
          ],
        },
        book: {
          findMany: async (args: any) => {
            if (!args.select?.title) return [{ id: 'book-mgmt', programId: 'prog-1' }]
            capturedBookWheres.push(args.where)
            const serialized = JSON.stringify(args.where)
            const hasKeywordFilter = Array.isArray(args.where.AND) && args.where.AND.some((clause: any) =>
              Array.isArray(clause?.OR) && clause.OR.some((entry: any) => 'title' in entry || 'author' in entry || 'titleEn' in entry))
            if (serialized.includes('الإدارة') || !hasKeywordFilter) {
              return [mgmtBook]
            }
            return []
          },
        },
        unit: {
          findMany: async (args: any) => {
            if (!args.select?.title) return [{ id: 'unit-active', programId: 'prog-1' }]
            capturedUnitWheres.push(args.where)
            const serialized = JSON.stringify(args.where)
            const actualSearch = Array.isArray(args.where.OR)
            const exactIds = args.where.id?.in
            if (serialized.includes('التعلم') || serialized.includes('النشط') ||
              (!actualSearch && Array.isArray(exactIds) && exactIds.includes(activeLearningUnit.id))) {
              return [activeLearningUnit]
            }
            return []
          },
        },
        programStudyGuide: {
          findMany: async () => [],
        },
      },
    }))

    const { extractLibrarySearchTerms, readCampusLibraryFacts } = await import('./src/lib/campus-library-facts.ts')
    const { findCampusLesson } = await import('./src/lib/campus-lesson.ts')

    // 1. Natural-language query strips filler words and does NOT pass full raw sentence to Prisma.
    const lessonTerms = extractLibrarySearchTerms('اشرحلي درس التعلم النشط')
    assert.ok(lessonTerms.includes('التعلم'))
    assert.ok(lessonTerms.includes('النشط'))
    assert.ok(!lessonTerms.includes('اشرحلي'))
    assert.ok(!lessonTerms.includes('درس'))
    const explainRes = await readCampusLibraryFacts({ query: 'اشرحلي درس التعلم النشط', kind: 'unit', mode: 'explain' })
    assert.equal(explainRes.status, 'ok')
    assert.equal(explainRes.items.length, 1)
    assert.equal(explainRes.items[0].title, 'التعلم النشط')
    assert.ok(explainRes.items[0].excerpts && explainRes.items[0].excerpts.length >= 1)
    const unitWhereQueries = capturedUnitWheres.map(where => JSON.stringify(where))
    assert.ok(unitWhereQueries.some(where => where.includes('التعلم') && where.includes('النشط')))
    assert.ok(unitWhereQueries.every(where => !where.includes('اشرحلي درس التعلم النشط') && !where.includes('summary') && !where.includes('content')))

    // 2. Generic browse query produces empty terms and omits keyword OR filter.
    assert.deepEqual(extractLibrarySearchTerms('شو في كتب بالمكتبة؟'), [])
    const browseRes = await readCampusLibraryFacts({ query: 'شو في كتب بالمكتبة؟', kind: 'book', mode: 'search' })
    assert.equal(browseRes.status, 'ok')
    assert.equal(browseRes.items.length, 1)
    assert.equal(browseRes.items[0].title, 'الإدارة الاستراتيجية')
    assert.ok(!JSON.stringify(capturedBookWheres.at(-1)).includes('"title":'))

    // 3. Hamza-insensitive query includes الإدارة variant so Postgres ILIKE matches.
    const hamzaTerms = extractLibrarySearchTerms('وين كتاب الادارة؟')
    assert.ok(hamzaTerms.includes('الادارة'))
    assert.ok(hamzaTerms.includes('الإدارة'))
    const hamzaRes = await readCampusLibraryFacts({ query: 'وين كتاب الادارة؟', kind: 'book', mode: 'search' })
    assert.equal(hamzaRes.status, 'ok')
    assert.equal(hamzaRes.items[0]?.title, 'الإدارة الاستراتيجية')

    // 4. findCampusLesson respects active exam locks (unit & comprehensive) and fails closed on DB error.
    hasActiveUnitExam = true
    assert.equal(await findCampusLesson('اشرحلي درس التعلم النشط'), undefined)
    hasActiveUnitExam = false

    const snapshot = JSON.stringify({ questions: [{}], durationMin: 90, passScore: 60 })
    comprehensive = [{
      candidateUserId: 'stu-2',
      startedAt: new Date(Date.now() - 10 * 60_000),
      questionSnapshot: snapshot,
      exam: { durationMin: 90 },
    }]
    assert.equal(await findCampusLesson('اشرحلي درس التعلم النشط'), undefined)
    comprehensive = []

    failLock = true
    assert.equal(await findCampusLesson('اشرحلي درس التعلم النشط'), undefined)
    failLock = false

    // 5. findCampusLesson denies units whose textEdition does not match the permission flag.
    editionAuthorized = false
    assert.equal(await findCampusLesson('اشرحلي درس التعلم النشط'), undefined)

    // 6. Unlocked and current-edition unit returns safely.
    editionAuthorized = true
    const found = await findCampusLesson('اشرحلي درس التعلم النشط')
    assert.equal(found?.title, 'التعلم النشط')
  `], { cwd: process.cwd(), stderr: 'pipe' } as any)
  expect({ exit: result.exitCode, error: result.stderr.toString() }).toEqual({ exit: 0, error: '' })
})

test('library reads discard stale sources if publication, text edition, or permission changes in flight', () => {
  const result = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    import { createHash } from 'node:crypto'
    const hash = (x: string) => createHash('sha256').update(x).digest('hex')
    const unit = {
      id: 'unit-fixture',
      title: 'تخطيط الأعمال',
      summary: 'التخطيط يتضمن تخصيص الموارد.',
      content: '[]',
      objectives: '[]',
      semester: 1,
      program: { titleAr: 'برنامج تجريبي' },
    }
    const actor = { id: 'reader', role: 'STUDENT', status: 'ACTIVE', email: 'reader@example.test', emailVerifiedAt: new Date() }
    const edition = hash(JSON.stringify(Object.entries({
      title: unit.title, summary: unit.summary, content: unit.content, objectives: unit.objectives,
    }).sort(([a], [b]) => a.localeCompare(b))))
    const key = 'CAMPUS_UNIT_' + hash(unit.id)
    let scenario = 'unchanged', flag: string | null, published: boolean, bodyReads: number
    let currentSummary: string
    const reset = (value: string) => {
      scenario = value; flag = 'read:' + edition; published = true; bodyReads = 0; currentSummary = unit.summary
    }
    mock.module('@/lib/campus-access', () => ({
      accessUser: async () => actor, allowed: async () => false, libraryAllowedForUser: async () => false,
      bookKey: (id: string) => 'CAMPUS_READ_' + hash(id), edition: () => edition, hash, sourceSelect: {},
    }))
    mock.module('@/lib/db', () => ({ db: {
      examAttempt: { findFirst: async () => null },
      programExamAttempt: { findMany: async () => [] },
      comprehensiveExamAttempt: { findMany: async () => [] },
      setting: { findMany: async (args: any) => {
        const matches = Array.isArray(args.where.key.in) ? args.where.key.in.includes(key) : key.startsWith(args.where.key.startsWith)
        return matches && flag ? [{ key, value: flag }] : []
      } },
      unit: { findMany: async (args: any) => {
        if (!published) return []
        if (!args.select?.title) return [{ id: unit.id, programId: 'program-fixture' }]
        const row = { ...unit, summary: currentSummary }
        if (args.select?.content) {
          bodyReads++
          if (bodyReads === 1) {
            if (scenario === 'revoke') flag = null
            if (scenario === 'restrict') flag = 'members:' + edition
            if (scenario === 'unpublish') published = false
            if (scenario === 'new-edition') currentSummary = 'نص جديد غير مصرح بنشره'
          } else if (scenario === 'late-revoke') flag = null
        }
        return [row]
      } },
    } }))
    const { readCampusLibraryFacts } = await import('./src/lib/campus-library-facts.ts')
    const scope = { kind: 'account', actorId: actor.id, role: 'STUDENT', enrollmentIds: [], admissionIds: [] } as const
    const read = () => readCampusLibraryFacts({ query: 'التخطيط', kind: 'unit', programId: 'program-fixture', mode: 'explain' }, scope)
    reset('unchanged')
    const control = await read()
    assert.equal(control.status, 'ok')
    assert.ok(control.items[0].excerpts.some((part: string) => part.includes('تخصيص الموارد')))
    for (const variant of ['revoke', 'restrict', 'unpublish', 'new-edition', 'late-revoke']) {
      reset(variant)
      const refused = await read()
      assert.deepEqual(refused, { status: 'not_accessible' }, variant)
      assert.ok(!JSON.stringify(refused).includes('تخصيص الموارد'), variant)
    }
  `], { stdout: 'pipe', stderr: 'pipe' })
  expect({ exit: result.exitCode, error: result.stderr.toString() }).toEqual({ exit: 0, error: '' })
})
