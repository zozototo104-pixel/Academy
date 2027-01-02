/// <reference types="bun-types" />
import { expect, test } from 'bun:test'

// Route-level transcript test (seq 840): the JSON route and the PDF route
// run against one synthetic verified student with an in-memory db double,
// so no real student data and no database are touched. The row builder,
// scope parser, grade presentation, admission selector/source, ownership
// gate and PDF builder are the real modules; only the session, the db,
// the grade calculator (counted, to prove ambiguous admission never runs
// it), the Arabic canvas/font registration and the official-PDF response
// helpers are doubled. rawProgramAttemptScore below mirrors the engine's
// documented rule (reviewed appeal finalScore, else the stored raw score
// before the coursework cap); the routes pass it through unchanged.
test('transcript routes: JSON rows match PDF tables (15 rows, zero, homework, ambiguous admission), %PDF paginates, admin/unverified get 403', () => {
  const child = Bun.spawnSync([process.execPath, '-e', String.raw`
    import assert from 'node:assert/strict'
    import { mock } from 'bun:test'

    const student = {
      id: 'stu-synthetic', name: 'طالب مصطنع', email: 'student@example.test',
      role: 'STUDENT', emailVerifiedAt: new Date('2026-01-01T00:00:00Z'),
      country: 'فلسطين', createdAt: new Date('2026-01-01T00:00:00Z'),
    }
    let currentUser = student
    // Two approved admissions for the same programme: binding is ambiguous.
    let admissions = [
      { id: 'adm-a', reference: 'REF-A', fullName: 'طالب مصطنع', country: 'فلسطين', status: 'APPROVED', approvedAt: new Date('2026-01-02T00:00:00Z'), thesisDeadline: null, supervisor: { name: 'مشرف أ' }, programId: 'prog1' },
      { id: 'adm-b', reference: 'REF-B', fullName: 'طالب مصطنع', country: 'فلسطين', status: 'APPROVED', approvedAt: new Date('2026-01-03T00:00:00Z'), thesisDeadline: null, supervisor: { name: 'مشرف ب' }, programId: 'prog1' },
    ]
    let calculateCalls = []
    let enrollmentCalls = 0
    let capturedPdf = null

    const enrollment = {
      id: 'enr1', userId: student.id, programId: 'prog1', status: 'ACTIVE',
      finalScore: null, certificateNo: null, completedUnits: '[]',
      createdAt: new Date('2026-01-05T00:00:00Z'),
      program: {
        id: 'prog1', titleAr: 'برنامج مصطنع', titleEn: 'Synthetic Program',
        description: null, category: 'دبلوم', hours: 120, admissionRules: null,
        units: [], books: [], assignments: [], programExams: [],
        _count: { units: 13 },
      },
    }
    // 13 unit exams (the first graded zero, the second graded 100 with a
    // pending appeal), 1 semester exam whose stored score is capped at
    // 50 while the engine raw score is 90, and 1 assignment: 15 rows,
    // past the PDF table cap of 14.
    const unitExams = Array.from({ length: 13 }, (_, i) => ({
      title: 'unit-' + (i + 1), passScore: 60,
      unit: { order: i + 1, title: 'part-' + (i + 1) },
      attempts: [{
        status: 'GRADED', score: i === 0 ? 0 : i === 1 ? 100 : 80,
        passed: i !== 0, appealStatus: i === 1 ? 'PENDING' : 'NONE',
        submittedAt: new Date('2026-02-01T00:00:00Z'),
      }],
    }))
    const programExams = [{
      title: 'semester-1', passScore: 60, semester: 1,
      attempts: [{
        status: 'GRADED', appealStatus: 'NONE', score: 50, finalScore: 50,
        feedback: JSON.stringify({ rawScoreBeforeCourseworkCap: 90 }),
        passed: false, submittedAt: new Date('2026-03-01T00:00:00Z'),
        createdAt: new Date('2026-03-01T00:00:00Z'), answers: [],
      }],
    }]
    const assignments = [{
      title: 'assignment-1', points: 10, semester: 1,
      submissions: [{
        score: 7, status: 'GRADED',
        submittedAt: new Date('2026-03-02T00:00:00Z'),
        gradedAt: new Date('2026-03-03T00:00:00Z'),
      }],
    }]

    mock.module('next/server', () => ({
      NextRequest: Request,
      NextResponse: class extends Response {
        static json(data, init) { return Response.json(data, init) }
      },
    }))
    mock.module('@/lib/db', () => ({
      db: {
        enrollment: { findMany: async ({ where }) => {
          enrollmentCalls++
          assert.equal(where.userId, currentUser.id, 'enrollment query stays owner-scoped')
          if (where.programId && where.programId !== 'prog1') return []
          if (where.id && where.id !== 'enr1') return []
          return [enrollment]
        } },
        exam: { findMany: async ({ where }) => {
          assert.equal(where.unit.programId, 'prog1')
          return unitExams
        } },
        programExam: { findMany: async ({ where }) => {
          assert.equal(where.programId, 'prog1')
          return programExams
        } },
        programAssignment: { findMany: async ({ where }) => {
          assert.equal(where.programId, 'prog1')
          return assignments
        } },
        admissionApplication: { findMany: async ({ where }) =>
          admissions.filter((a) => a.programId === where.programId) },
      },
    }))
    mock.module('@/lib/auth', () => ({ requireUser: async () => currentUser }))
    mock.module('@/lib/learning-material-policy', () => ({ visibleStudyBooks: () => ({}) }))
    mock.module('@/lib/program-tracks', () => ({ academicProfileFromRules: () => null }))
    mock.module('@/lib/trainer-portal-scope', () => ({ excludeTrainerPayments: {} }))
    mock.module('@/lib/final-grade', () => ({
      calculateFinalGrade: async (input) => {
        calculateCalls.push(input)
        return { score: 88, earnedScore: 88, progressScore: 88, components: [], missing: [], weightSource: 'category_default' }
      },
      rawProgramAttemptScore: (attempt) => {
        if (attempt.appealStatus === 'REVIEWED' && typeof attempt.finalScore === 'number') return attempt.finalScore
        let raw = null
        try { raw = JSON.parse(attempt.feedback || '{}')?.rawScoreBeforeCourseworkCap } catch {}
        if (raw !== null && raw !== undefined && raw !== '' && Number.isFinite(Number(raw))) return Number(raw)
        return attempt.finalScore ?? attempt.score
      },
    }))
    mock.module('@/lib/pdf/official', () => ({
      pdfDate: (v) => v ? new Date(v).toISOString().slice(0, 10) : '—',
      pdfPercent: (v) => typeof v === 'number' && Number.isFinite(v) ? (Math.round(v * 100) / 100) + '%' : '—',
      pdfSafeText: (v, fallback = '—') => v === null || v === undefined || v === '' ? fallback : String(v),
      pdfResponse: (pdf, filename) => new Response(pdf, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="' + filename + '"' },
      }),
    }))
    mock.module('@/lib/pdf-arabic', () => ({
      loadArabicCanvas: async () => {},
      drawArabicImage: () => 20,
      toVisualArabic: (s) => s,
    }))
    mock.module('@/lib/invoice-pdf', () => ({
      ARABIC_FONT_NAME: 'helvetica',
      registerArabicFont: () => false,
      safeText: (v, fallback = '—') => v === null || v === undefined || v === '' ? fallback : String(v),
    }))

    // Real PDF builder, wrapped only to capture its input and to render
    // uncompressed so page objects can be counted.
    const { buildTranscriptPdf: realBuildTranscriptPdf } = await import('./src/lib/transcript-pdf.ts')
    mock.module('@/lib/transcript-pdf', () => ({
      buildTranscriptPdf: (opts) => {
        capturedPdf = opts
        return realBuildTranscriptPdf(opts, { compress: false })
      },
    }))

    const jsonRoute = await import('./src/app/api/transcript/route.ts')
    const pdfRoute = await import('./src/app/api/pdf/transcript/route.ts')
    const req = (path) => ({ nextUrl: new URL('http://localhost' + path) })

    // --- Verified student, ambiguous admission: JSON ---
    const jsonRes = await jsonRoute.GET(req('/api/transcript?enrollmentId=enr1'))
    assert.equal(jsonRes.status, 200)
    const body = await jsonRes.json()
    assert.equal(body.programs.length, 1)
    const program = body.programs[0]
    assert.equal(program.rows.length, 15, '13 units + semester + assignment')
    assert.equal(program.rows[0].bestScore, 0, 'graded zero stays zero')
    assert.equal(program.rows[0].resultStatus, 'final')
    assert.equal(program.rows[1].resultStatus, 'pending', 'graded unit with pending appeal is not final')
    assert.equal(program.rows[1].bestScore, null, 'pending-appeal unit score is not displayed as final')
    assert.equal(program.rows[1].passed, false)
    const semesterRow = program.rows.find((r) => r.kind === 'SEMESTER')
    assert.equal(semesterRow.bestScore, 90, 'semester row is the engine raw score, not the capped 50')
    assert.equal(semesterRow.scoreBasis, 'raw-program-attempt-score')
    const assignmentRows = program.rows.filter((r) => r.kind === 'ASSIGNMENT')
    assert.equal(assignmentRows.length, 1, 'assignment appears once')
    assert.equal(assignmentRows[0].bestScore, 70)
    assert.deepEqual(
      { total: body.summary.totalExams, passed: body.summary.passedExams, avg: body.summary.averageScore },
      { total: 15, passed: 12, avg: 74 },
      'summary counts every row once, assignment included once, pending-appeal unit uncounted',
    )
    assert.equal(program.admissionAmbiguous, true)
    assert.equal(program.gradeStatus, 'unavailable')
    assert.equal(program.gradeUnavailableReason, 'admission-ambiguous')
    assert.equal(program.finalScore, null)
    assert.equal(program.gradebook, null, 'raw calculator payload is not republished')
    assert.equal(calculateCalls.length, 0, 'ambiguous admission never runs the calculator')

    // --- Same student, same fixture: PDF ---
    const pdfRes = await pdfRoute.GET(req('/api/pdf/transcript?enrollmentId=enr1'))
    assert.equal(pdfRes.status, 200)
    assert.match(pdfRes.headers.get('content-type') || '', /application\/pdf/)
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer())
    assert.equal(new TextDecoder().decode(pdfBytes.subarray(0, 4)), '%PDF')
    const pdfText = Buffer.from(pdfBytes).toString('latin1')
    const pageObjects = pdfText.match(/\/Type \/Page\b/g) || []
    assert.ok(pageObjects.length >= 2, '15 rows paginate past one page, got ' + pageObjects.length)
    assert.equal(calculateCalls.length, 0, 'PDF route also blocks the calculator when ambiguous')

    // The PDF tables are exactly the JSON rows, chunked at 14 with a
    // continuation table: nothing cut, nothing repeated.
    assert.ok(capturedPdf, 'PDF builder received its input')
    assert.deepEqual(capturedPdf.tables.map((t) => t.rows.length), [14, 1])
    assert.match(capturedPdf.tables[1].title, /تابع 2/)
    const printable = capturedPdf.tables.flatMap((t) => t.rows)
    assert.deepEqual(
      printable.map((r) => r[0]),
      program.rows.map((r) => r.title),
      'PDF row titles equal JSON row titles in order',
    )
    assert.deepEqual(
      printable.map((r) => r[2]),
      program.rows.map((r) => r.bestScore === null ? '—' : r.bestScore + '%'),
      'PDF row scores equal JSON row scores, zero included',
    )
    assert.equal(printable.filter((r) => r[0] === 'assignment-1').length, 1)
    assert.equal(printable[0][2], '0%', 'zero prints as 0%, not as missing')
    assert.deepEqual(printable[1].slice(2, 4), ['—', 'قيد الاعتماد'],
      'pending-appeal unit prints as pending in the PDF, same rule as JSON')
    const summarySection = capturedPdf.sections.find((s) => s.title.includes('Academic Summary'))
    const summaryValues = Object.fromEntries(summarySection.rows.map((r) => [r.label, r.value]))
    assert.equal(summaryValues['عدد التقييمات'], body.summary.totalExams)
    assert.equal(summaryValues['التقييمات المجتازة'], body.summary.passedExams)
    assert.equal(summaryValues['المتوسط العام'], body.summary.averageScore + '%')

    // --- Single bound admission: calculator runs with its id ---
    admissions = [admissions[0]]
    const boundRes = await jsonRoute.GET(req('/api/transcript?enrollmentId=enr1'))
    assert.equal(boundRes.status, 200)
    const boundBody = await boundRes.json()
    assert.equal(boundBody.programs[0].admissionAmbiguous, false)
    assert.equal(boundBody.programs[0].gradeStatus, 'recorded')
    assert.equal(boundBody.programs[0].finalScore, 88)
    assert.deepEqual(calculateCalls, [{ userId: student.id, programId: 'prog1', admissionId: 'adm-a' }])

    // --- Admin and unverified student: 403 on both routes, no db read ---
    for (const denied of [
      { ...student, id: 'admin-synthetic', role: 'ADMIN' },
      { ...student, id: 'unverified-synthetic', emailVerifiedAt: null },
    ]) {
      currentUser = denied
      const before = enrollmentCalls
      const deniedJson = await jsonRoute.GET(req('/api/transcript'))
      assert.equal(deniedJson.status, 403, denied.role + ' JSON transcript is refused')
      const deniedPdf = await pdfRoute.GET(req('/api/pdf/transcript'))
      assert.equal(deniedPdf.status, 403, denied.role + ' PDF transcript is refused, no empty PDF')
      assert.equal(enrollmentCalls, before, 'refusal happens before any enrollment read')
    }
    currentUser = student
    console.log('transcript-route-ok')
  `], { cwd: process.cwd(), stderr: 'pipe', stdout: 'pipe', timeout: 20_000 })
  if (child.exitCode) throw new Error(child.stderr.toString())
  expect(child.stdout.toString()).toContain('transcript-route-ok')
  expect(child.exitCode).toBe(0)
}, 30_000)
