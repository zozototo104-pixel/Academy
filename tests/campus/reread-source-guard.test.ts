import { expect, test } from 'bun:test'
import { campusExactFactsSignature, campusExactRereadGuard } from '../../src/lib/campus-source-integrity'

const messages = { denied: 'denied', changed: 'changed', unavailable: 'unavailable' }

test('exact re-read guard keeps empty in the snapshot and fails closed without a verifier', async () => {
  const empty = [{ type: 'support_status', source: 'official-support-ticket', value: 'لا يوجد سجل', outcome: 'empty' }]
  const answer = [{ type: 'support_status', source: 'official-support-ticket', value: 'يوجد سجل', outcome: 'answer' }]
  expect(campusExactFactsSignature(empty)).not.toBe(campusExactFactsSignature(answer))
  expect(await campusExactRereadGuard(empty, undefined, messages)())
    .toEqual({ outcome: 'unavailable', reason: 'unavailable' })
  expect(await campusExactRereadGuard(undefined, async () => empty, messages)())
    .toEqual({ outcome: 'unavailable', reason: 'unavailable' })

  let calls = 0
  const reread = async () => { calls++; return calls === 1 ? empty : answer }
  expect(await campusExactRereadGuard(empty, reread, messages)()).toBeUndefined()
  expect(await campusExactRereadGuard(empty, reread, messages)())
    .toEqual({ outcome: 'unavailable', reason: 'changed' })
  expect(calls).toBe(2)
  expect(await campusExactRereadGuard(empty, async () => [], messages)()).toEqual({outcome:'unavailable',reason:'unavailable'})
  expect(await campusExactRereadGuard(empty, async () => [{...empty[0],outcome:'unavailable'}], messages)()).toEqual({outcome:'unavailable',reason:'unavailable'})
  expect(await campusExactRereadGuard(empty, async () => [{...empty[0],outcome:'denied'}], messages)()).toEqual({outcome:'denied',reason:'denied'})
  expect(campusExactFactsSignature([{...empty[0],sensitivity:'private'}])).not.toBe(campusExactFactsSignature(empty))
})

test('finance, today, admin and support mocks perform an actual same-scope re-read', () => {
  const result = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'

    mock.module('@prisma/client', () => ({ Prisma:{ JsonNull:null, DbNull:null }, PrismaClient:class {} }))
    let actor = { id:'student-a', role:'STUDENT', status:'ACTIVE', email:'a@example.test', emailVerifiedAt:new Date() }
    let financeRows = []
    let financeReads = 0
    let adminCount = 0
    let adminReads = 0
    let supportRows = []
    let supportReads = 0
    let ticketRows = []
    let ticketReads = 0
    const seen = { finance:[], admin:[], support:[], ticket:[] }

    mock.module('@/lib/auth', () => ({ getCurrentUser: async () => actor }))
    mock.module('@/lib/campus-access', () => ({ accessUser: async () => actor }))
    mock.module('@/lib/email-verification', () => ({ shouldRequireEmailVerification: () => false }))
    mock.module('@/lib/tuition-installments', () => ({ readActiveTuitionInstallmentAppeal: async () => null }))
    mock.module('@/lib/db', () => ({ db: {
      admissionApplication: { findFirst: async () => ({ id:'adm-a' }) },
      enrollment: { findFirst: async () => ({ id:'enr-a' }) },
      payment: {
        findMany: async spec => {
          financeReads++
          seen.finance.push(JSON.stringify({ ...spec.where, status:undefined }))
          return financeRows.filter(row => spec.where.status.in.includes(row.status))
        },
        count: async spec => {
          adminReads++
          seen.admin.push(JSON.stringify(spec.where))
          assert.deepEqual(spec.where, { status:'UNPAID' })
          return adminCount
        },
      },
      $queryRaw: async (sql, ...params) => {
        supportReads++
        seen.support.push([...params])
        return supportRows
      },
      humanHandoffRequest: { findMany: async spec => {
        ticketReads++
        seen.ticket.push(JSON.stringify(spec.where))
        return ticketRows
      } },
    } }))

    const { campusExactRereadGuard } = await import('./src/lib/campus-source-integrity.ts')
    const { readCampusFinanceFacts } = await import('./src/lib/campus-finance-facts.ts')
    const { readCampusAdminFields } = await import('./src/lib/campus-admin-facts.ts')
    const { adminCountLabels } = await import('./src/lib/campus-admin-fields.ts')
    const { readCampusSupportFacts } = await import('./src/lib/campus-support-facts.ts')
    const { readCampusSupportTicketFacts, supportTicketFactsToTypedFacts } =
      await import('./src/lib/campus-support-ticket-facts.ts')
    const { financeFactsToTypedFacts, supportFactsToTypedFacts } = await import('./src/lib/campus-agent.ts')
    const { agendaFacts } = await import('./src/lib/campus-today-dialogue.ts')
    const msgs = { denied:'denied', changed:'changed', unavailable:'unavailable' }
    const studentScope = { kind:'programme', actorId:'student-a', role:'STUDENT', programId:'p1',
      admissionIds:['adm-a'], enrollmentIds:['enr-a'] }
    const accountScope = { kind:'account', actorId:'student-a', role:'STUDENT',
      admissionIds:['adm-a'], enrollmentIds:['enr-a'] }

    // Finance empty -> a record appears before delivery. The guard must
    // call the official reader again with the same programme/scope and
    // the same field/question projection, then block the stale empty.
    const financePlan = { tools:[{ name:'finance.invoices' }], excluded:[], strictSource:true }
    const financeOptions = { field:'current_invoice', question:'شو وضع الفاتورة AACT-INV-2026-0001؟' }
    const readFinance = async () => financeFactsToTypedFacts(
      await readCampusFinanceFacts('p1', studentScope), financePlan, financeOptions)
    const financeEmpty = await readFinance()
    assert.equal(financeEmpty[0].outcome, 'empty')
    financeRows = [{ invoiceNo:'AACT-INV-2026-0001', purpose:'TUITION', status:'UNPAID', currency:'USD',
      amountCents:12000, amount:120, admissionId:'adm-a',
      admission:{ programId:'p1', program:'برنامج', programRef:{ titleAr:'برنامج' } },
      enrollmentId:'enr-a', enrollment:{ programId:'p1', admissionId:'adm-a', program:{ titleAr:'برنامج' } },
      proofs:[], waiverCodes:[], waiverStatus:null, refundClaim:null }]
    const financeBefore = financeReads
    assert.deepEqual(await campusExactRereadGuard(financeEmpty, readFinance, msgs)(),
      { outcome:'unavailable', reason:'changed' })
    assert.ok(financeReads > financeBefore)
    assert.equal(new Set(seen.finance).size, 1)

    // Today empty -> a task appears. agendaFacts itself is re-invoked;
    // programme and expected actor are the original parameters.
    let todayTasks = []
    let todayReads = 0
    const readToday = () => agendaFacts(async () => {
      todayReads++
      return Response.json({ checkedAt:'2026-01-01T00:00:00Z', accountId:'student-a', tasks:todayTasks })
    }, 'p1', 'student-a')
    const todayEmpty = await readToday()
    assert.equal(todayEmpty[0].outcome, 'empty')
    todayTasks = [{ kind:'assignment', title:'بحث', resourceId:'r1', programId:'p1',
      programTitle:'برنامج', dueAt:'2026-01-01T01:00:00Z' }]
    assert.deepEqual(await campusExactRereadGuard(todayEmpty, readToday, msgs)(),
      { outcome:'unavailable', reason:'changed' })
    assert.equal(todayReads, 2)

    // Admin selected field only: zero is an answer, then the count moves.
    actor = { id:'admin-a', role:'ADMIN', status:'ACTIVE', email:'admin@example.test', emailVerifiedAt:new Date() }
    const adminScope = { kind:'account', actorId:'admin-a', role:'ADMIN', admissionIds:[], enrollmentIds:[] }
    const fields = ['unpaidInvoices']
    const readAdmin = async () => {
      const read = await readCampusAdminFields(fields, adminScope)
      assert.equal(read.status, 'ok')
      return fields.map(field => ({ type:'admin_transactions', source:'official-admin-record',
        value:'على مستوى المنصة: ' + read.counts[field] + ' ' + adminCountLabels[field] }))
    }
    const adminZero = await readAdmin()
    assert.match(adminZero[0].value, /: 0 /)
    adminCount = 1
    assert.deepEqual(await campusExactRereadGuard(adminZero, readAdmin, msgs)(),
      { outcome:'unavailable', reason:'changed' })
    assert.equal(adminReads, 2)
    assert.equal(new Set(seen.admin).size, 1)

    // Support aggregate empty (answer-shaped zero) and specific-ticket
    // empty both re-read under the original account scope/category/target.
    actor = { id:'student-a', role:'STUDENT', status:'ACTIVE', email:'a@example.test', emailVerifiedAt:new Date() }
    const supportPlan = { tools:[{ name:'support.status' }], excluded:[], strictSource:true }
    const readSupport = async () => supportFactsToTypedFacts(
      await readCampusSupportFacts(accountScope, 'requests'), supportPlan, 'requests')
    const supportEmpty = await readSupport()
    assert.match(supportEmpty[0].value, /لا تظهر/)
    supportRows = [{ kind:'requests', status:'NEW', total:1, replied:0 }]
    assert.deepEqual(await campusExactRereadGuard(supportEmpty, readSupport, msgs)(),
      { outcome:'unavailable', reason:'changed' })
    assert.equal(supportReads, 2)
    assert.deepEqual(seen.support[0], seen.support[1])

    const reference = 'c' + 'a'.repeat(24)
    const target = { kind:'specific', references:[reference] }
    const readTicket = async () => supportTicketFactsToTypedFacts(
      await readCampusSupportTicketFacts(target, accountScope))
    const ticketEmpty = await readTicket()
    assert.equal(ticketEmpty[0].outcome, 'empty')
    ticketRows = [{ id:reference, status:'NEW', createdAt:new Date('2026-01-01T00:00:00Z'), campusReply:null }]
    assert.deepEqual(await campusExactRereadGuard(ticketEmpty, readTicket, msgs)(),
      { outcome:'unavailable', reason:'changed' })
    assert.equal(ticketReads, 2)
    assert.equal(new Set(seen.ticket).size, 1)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  expect({ exit: result.exitCode, error: result.stderr.toString() }).toEqual({ exit: 0, error: '' })
})
