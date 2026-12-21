import { expect, test } from 'bun:test'

test('campus library facts enforce active exam lock, publication flags, entitlement gating, and safe excerpts', () => {
  const result = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    import { createHash } from 'node:crypto'

    const hash = (s: string) => createHash('sha256').update(s).digest('hex')
    let actor: any = { id: 'stu-1', email: 'stu@example.test', status: 'ACTIVE', role: 'STUDENT', emailVerifiedAt: new Date() }
    let hasActiveExam = false
    let libraryPaid = false
    let failDb = false
    const dummyHash = 'a'.repeat(64)

    mock.module('@/lib/campus-access', () => ({
      accessUser: async () => actor,
      allowed: async () => libraryPaid,
      bookKey: (id: string) => 'CAMPUS_READ_' + hash(id),
      edition: () => dummyHash,
      hash,
      sourceSelect: {},
    }))
    mock.module('@/lib/db', () => ({
      db: {
        examAttempt: { findFirst: async () => (hasActiveExam ? { id: 'ex-1' } : null) },
        programExamAttempt: { findFirst: async () => null },
        setting: {
          findMany: async (args: any) => {
            if (failDb) throw new Error('private db failure')
            const prefix = args.where.key.startsWith
            if (prefix === 'CAMPUS_READ_') {
              return [
                { key: 'CAMPUS_READ_' + hash('book-public'), value: 'read:' + dummyHash },
                { key: 'CAMPUS_READ_' + hash('book-private'), value: 'private:' + dummyHash },
              ]
            }
            if (prefix === 'CAMPUS_UNIT_') {
              return [
                { key: 'CAMPUS_UNIT_' + hash('unit-members'), value: 'members:' + dummyHash },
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
            return [
              {
                id: 'unit-members',
                title: 'وحدة التخطيط الاستراتيجي',
                semester: 1,
                program: { titleAr: 'برنامج الإدارة' },
                summary: 'يشرح هذا الفصل مفهوم التخطيط الاستراتيجي وتحديد الأهداف.',
                objectives: '[]',
                content: '[]',
              },
            ]
          },
        },
        programStudyGuide: { findMany: async () => [] },
      },
    }))

    const { readCampusLibraryFacts } = await import('./src/lib/campus-library-facts.ts')

    // 1. Active exam locks library search & explain completely.
    hasActiveExam = true
    assert.deepEqual(await readCampusLibraryFacts({ query: 'التخطيط', mode: 'explain' }), { status: 'exam_locked' })

    // 2. Without library entitlement: public book is readable, members unit is unreadable with NO excerpts.
    hasActiveExam = false
    libraryPaid = false
    const freeRes = await readCampusLibraryFacts({ query: 'التخطيط', kind: 'all', mode: 'explain' })
    assert.equal(freeRes.status, 'ok')
    assert.equal(freeRes.libraryEntitled, false)
    const book = freeRes.items.find(i => i.kind === 'book')
    const unit = freeRes.items.find(i => i.kind === 'unit')
    assert.equal(book?.readable, true)
    assert.equal(unit?.readable, false)
    assert.equal(unit?.excerpts, undefined)
    assert.ok(!JSON.stringify(freeRes).includes('book-private'))
    assert.ok(!JSON.stringify(freeRes).includes('unit-members'))
    assert.ok(!JSON.stringify(freeRes).includes('تحديد الأهداف'))

    // 3. With library entitlement: members unit is readable and explain returns bounded safe excerpts.
    libraryPaid = true
    const paidRes = await readCampusLibraryFacts({ query: 'التخطيط', kind: 'unit', mode: 'explain' })
    assert.equal(paidRes.status, 'ok')
    assert.equal(paidRes.libraryEntitled, true)
    assert.equal(paidRes.items[0].readable, true)
    assert.ok(paidRes.items[0].excerpts && paidRes.items[0].excerpts.length >= 1)
    assert.ok(paidRes.items[0].excerpts![0].includes('التخطيط'))

    // 4. DB failure returns unavailable.
    failDb = true
    assert.deepEqual(await readCampusLibraryFacts({ query: 'كتاب' }), { status: 'unavailable' })
  `], { cwd: process.cwd(), stderr: 'pipe' })
  expect({ exit: result.exitCode, error: result.stderr.toString() }).toEqual({ exit: 0, error: '' })
})
