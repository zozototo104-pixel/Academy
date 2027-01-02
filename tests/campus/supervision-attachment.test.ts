import {test,expect} from 'bun:test'
import {isPrivateStorageKey} from '../../src/lib/prod-safety'
import {fileConversationAvailable} from '../../src/lib/campus-meeting'

test('supervision files stay private and use human channels including hybrid programmes',()=>{
  expect(isPrivateStorageKey('supervision-private/one.pdf')).toBe(true)
  const thread={programId:'p',status:'THESIS',supervisionMode:'HYBRID'}
  expect(fileConversationAvailable(thread)).toBe(true)
  expect(fileConversationAvailable({...thread,supervisionMode:'AI'})).toBe(false)
  expect(fileConversationAvailable({...thread,status:'REJECTED'})).toBe(false)
})

test('official channel gates file bytes on both parties, current admission, enrolment and replay',()=>{
  const child=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    import {NextRequest} from 'next/server'
    let actor={role:'STUDENT',id:'a'},status='ACTIVE',writes=0,notifications=0,record,stored
    const app={userId:'a',programId:'p',status:'THESIS',user:{role:'STUDENT',id:'a',status:'ACTIVE',email:'a@example.invalid',emailVerifiedAt:new Date()},
      supervisorId:'b',supervisor:{role:'SUPERVISOR',id:'b',status:'ACTIVE'},supervisionMode:'HYBRID'}
    const db={
      $transaction:async fn=>fn(db),$queryRaw:async()=>[],
      admissionApplication:{findUnique:async()=>app},enrollment:{findUnique:async()=>({status})},
      supervisorChannelMessage:{findUnique:async({where})=>record?.id===where.id?record:null,create:async({data})=>{record=data}}
    }
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/db',()=>({db}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/notify',()=>({notify:async id=>{notifications++;assert.equal(id,'b')}}))
    mock.module('@/lib/storage',()=>({
      storeFileBufferAtKey:async file=>{writes++;stored=file;return {provider:'local'}},
      readStoredFile:async({key})=>{assert.equal(key,stored.key);return stored}
    }))
    const {GET,POST}=await import('./src/app/api/supervisor/messages/file/route')
    const endpoint='https://qa.invalid/api/supervisor/messages/file'
    const headers={'content-type':'application/pdf','x-recipient':'b','x-admission':'aa','x-request-id':crypto.randomUUID(),'sec-fetch-site':'same-origin'}
    const pdf='%PDF-1.7 synthetic only %%EOF'
    const send=(body=pdf)=>POST(new NextRequest(endpoint,{method:'POST',headers,body}))
    const get=()=>GET(new NextRequest(endpoint+'?id='+record.id))
    assert.equal((await send('invalid')).status,400)
    status='PENDING_PAYMENT';assert.equal((await send()).status,403)
    status='CERTIFIED';assert.equal((await send()).status,403)
    status='ACTIVE';assert.equal((await send()).status,200)
    assert.equal((await send()).status,200)
    assert.equal(record.audience,'HUMAN')
    assert.equal(record.scope,'SUPERVISION')
    assert.equal(writes,1);assert.equal(notifications,1)
    assert.equal((await (await get()).text()),pdf)
    actor={id:'b',role:'SUPERVISOR'}
    const download=await get()
    assert.equal(download.status,200)
    assert.equal(download.headers.get('content-disposition'),'attachment; filename="supervision.pdf"')
    assert.equal(download.headers.get('content-type'),'application/pdf')
    assert.equal(await download.text(),pdf)
    actor={id:'admin',role:'ADMIN'};assert.equal((await get()).status,403)
    actor={id:'other',role:'STUDENT'};assert.equal((await get()).status,403)
    app.supervisorId='c';app.supervisor.id='c'
    for(const id of ['b','c']){actor={id,role:'SUPERVISOR'};assert.equal((await get()).status,403)}
    actor={id:'a',role:'STUDENT'};assert.equal((await send()).status,403)
  `])
  if(child.exitCode)throw Error(child.stderr.toString())
})
