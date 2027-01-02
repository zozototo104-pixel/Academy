import {test} from 'bun:test'
import assert from 'node:assert/strict'
import {assignmentReminders, canRemindPayment, orderTodayTasks} from '../../src/lib/campus-today'
import {decodeTodaySnapshot, recheckTodayArrival} from '../../src/components/campus/campus-today-response'
import {todayTaskDestination} from '../../src/components/campus/campus-today-tasks'

const now = new Date('2026-01-10T09:00:00Z')
const dueAt = new Date(+now + 3600000)
const programs = [{id:'p1', title:'الإدارة'}, {id:'p2', title:'الإدارة'}]

// Synthetic records at the boundary between today's server helpers and the UI.
function snapshot(accountId:string, submission:string|null, proof:string|null, programId = 'p1') {
  const tasks = assignmentReminders([{
    id:'work', programId, title:'واجب', promptVisible:true, opensAt:now, dueAt,
    submission:submission ? {status:submission} : null,
  }], programId, now)
  if (canRemindPayment({status:'UNPAID', proofs:proof ? [{status:proof}] : []})) {
    tasks.push({kind:'payment', programId, title:'فاتورة', resourceId:'inv-1'})
  }
  const result = decodeTodaySnapshot({
    accountId, checkedAt:now.toISOString(), tasks:orderTodayTasks(tasks, programs),
  }, +now)
  assert.ok(result)
  return result
}

test('today reflects submission, revision and payment proof changes before arrival', () => {
  const initial = snapshot('a', null, null)
  assert.deepEqual(initial.tasks.map(t => t.kind), ['assignment','payment'])
  const selections = initial.tasks.map(task => ({
    accountId:initial.accountId, task, destination:todayTaskDestination(task, +now),
  }))
  const submitted = snapshot('a', 'SUBMITTED', null)
  const pending = snapshot('a', 'SUBMITTED', 'PENDING')
  const revision = snapshot('a', 'NEEDS_REVISION', 'ACCEPTED')
  assert.deepEqual(submitted.tasks.map(t => t.kind), ['payment'])
  assert.deepEqual(pending.tasks, [])
  assert.deepEqual(revision.tasks.map(t => t.kind), ['assignment'])
  assert.equal(recheckTodayArrival(selections[0], submitted, +now), null)
  assert.equal(recheckTodayArrival(selections[1], submitted, +now), submitted.tasks[0])
  assert.equal(recheckTodayArrival(selections[1], pending, +now), null)
})

test('same titles and resource ids cannot carry a selection across accounts or programs', () => {
  const original = snapshot('a', null, null)
  for (const task of original.tasks) {
    const selected = {accountId:original.accountId, task, destination:todayTaskDestination(task, +now)}
    assert.equal(recheckTodayArrival(selected, original, +now), task)
    for (const accountId of ['b','c','d','e']) {
      assert.equal(recheckTodayArrival(selected, snapshot(accountId, null, null), +now), null)
    }
    assert.equal(recheckTodayArrival(selected, snapshot('a', null, null, 'p2'), +now), null)
  }
})
