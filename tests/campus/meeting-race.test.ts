import { test, expect } from 'bun:test'

test('meeting send aborts before writing or notifying if reassigned after the initial read', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    import {NextRequest} from 'next/server'
    let writes=0, alerts=0, checked=0
    const supervisorChannelMessage={create:async()=>{writes++;return {id:'x'}}}
    mock.module('@/lib/auth',()=>({requireUser:async()=>({id:'s',role:'STUDENT'})}))
    mock.module('@/lib/notify',()=>({notify:async()=>alerts++,notifyAdmins:async()=>alerts++}))
    mock.module('@/lib/supervisor-thread-ai',()=>({generateSupervisorThreadReply:async()=>null}))
    mock.module('@/lib/db',()=>({db:{
      admissionApplication:{findUnique:async()=>({id:'a',userId:'s',supervisorId:'t',
        status:'THESIS',supervisionMode:'HUMAN',supervisor:{id:'t',role:'SUPERVISOR',status:'ACTIVE'}})},
      supervisorChannelMessage,
      $transaction:async f=>f({supervisorChannelMessage,$queryRaw:async(parts,...params)=>{
        assert.match(parts.join('?'),/FOR SHARE OF a,s/)
        assert.deepEqual(params,['a','s','t'])
        checked++
        return []
      }})
    }}))
    const {POST}=await import('./src/app/api/supervisor/messages/route')
    const response=await POST(new NextRequest('https://example.invalid/api/supervisor/messages',{
      method:'POST',body:JSON.stringify({admissionId:'a',meetingSupervisorId:'t',audience:'HUMAN',content:'meeting'})
    }))
    assert.deepEqual([response.status,checked,writes,alerts],[409,1,0,0])
  `])
  if (result.exitCode) throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('the in-room appointment sends the confirmed human recipient to the existing atomic guard', async () => {
  const hall = await Bun.file('src/components/campus/CampusHall.tsx').text()
  const form = hall.slice(hall.indexOf('function Appointment('), hall.indexOf('const destinations:'))
  const confirmed = form.indexOf('window.confirm(')
  const requested = form.indexOf('fetch("/api/supervisor/messages"')
  expect(confirmed).toBeGreaterThan(0)
  expect(requested).toBeGreaterThan(confirmed)
  expect(form.slice(confirmed, requested)).toContain('target.supervisor.name')
  expect(form.slice(requested)).toContain('meetingSupervisorId:target.supervisor.id')
  expect(form.slice(requested)).toContain('audience:"HUMAN"')
})
