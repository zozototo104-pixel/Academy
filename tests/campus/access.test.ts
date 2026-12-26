import { test, expect } from 'bun:test'

test('campus plans: admin controls, invoice ownership, expiration, paid voice approval, suspension and revocation', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    import {NextRequest} from 'next/server'
    let registrations=[{status:'ACTIVE'}]
    const student={status:'ACTIVE',id:'a',email:'test@example.org',role:'STUDENT',emailVerifiedAt:new Date()}
    const admin={id:'m',role:'ADMIN',status:'ACTIVE'}
    let user=student,mode='LIVE'
    const settings=new Map(), bills=new Map()
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>user}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-publications',()=>({books:{},units:{},guides:{}}))
    mock.module('@/lib/payments',()=>({getGatewayConfig:async()=>({mode})}))
    mock.module('@/lib/db',()=>({db:{
      enrollment:{findMany:async()=>registrations},
      user:{findUnique:async()=>student},
      setting:{findUnique:async({where})=>({value:settings.get(where.key)}),
        upsert:async({create})=>settings.set(create.key,create.value)},
      payment:{
        findFirst:async({where})=>[...bills.values()].reverse().find(b=>b.status===where.status && b.userId===where.userId &&
          b.purpose===where.purpose && b.invoiceNo.startsWith(where.invoiceNo.startsWith)),
        upsert:async({create})=>{
          if(!bills.has(create.invoiceNo)) bills.set(create.invoiceNo,{...create,status:'UNPAID'})
          return bills.get(create.invoiceNo)
        }
      }
    }}))
    const {POST,GET}=await import('./src/app/api/campus/access/route')
    const url='https://academy.test/api/campus/access'
    const post=(body,site='same-origin')=>POST(new NextRequest(url,{method:'POST',headers:{'content-type':'application/json','sec-fetch-site':site},body:JSON.stringify(body)}))
    const state=async plan=>await (await GET(new NextRequest(url+'?plan='+plan))).json()
    const offer={action:'price',plan:'library',days:30,cents:400}
    const buy={...offer,action:'buy',userId:'other'}
    const grant={action:'voice',id:'a',enabled:true}
    assert.equal((await post(offer)).status,403)
    assert.equal((await post(grant)).status,403)
    user=admin
    const {voicePermission,allowed}=await import('./src/lib/campus-access')
    assert.equal((await state('voice')).automatic,true)
    assert.equal(await voicePermission(),'admin')
    assert.equal(await allowed('voice'),true)
    assert.equal(await allowed('library'),false)
    assert.equal(bills.size,0)
    assert.equal(settings.size,0)
    user={...admin,role:'STAFF'}
    assert.equal(await voicePermission(),null)
    user=null
    assert.equal(await voicePermission(),null)
    user=admin
    assert.equal((await post(offer,'cross-site')).status,403)
    await post(offer)
    assert.equal((await post({...offer,annual:true})).status,403)
    assert.equal((await post({...offer,annual:true,cents:4000,days:365})).status,200)
    assert.deepEqual((await state('library')).annual,{cents:4000,days:365})
    assert.deepEqual((await state('library')).price,{cents:400,days:30})
    await post({...offer,plan:'voice'})
    user=student
    assert.equal((await post({...buy,cents:1})).status,409)
    mode='SANDBOX'
    assert.equal((await post(buy)).status,409)
    mode='LIVE'
    const {invoice}=await (await post(buy)).json()
    assert.equal((await (await post(buy)).json()).invoice,invoice)
    assert.equal(bills.size,1)
    assert.equal(bills.get(invoice).userId,'a')
    assert.equal((await state('library')).active,false)
    Object.assign(bills.get(invoice),{status:'PAID',paidAt:new Date()})
    assert.equal((await state('library')).active,true)
    user={...student,id:'other'}
    assert.equal((await state('library')).active,false)
    user=student
    bills.get(invoice).paidAt=new Date(Date.now()-31*86400000)
    assert.equal((await state('library')).active,false)
    const voice=await (await post({...buy,plan:'voice'})).json()
    Object.assign(bills.get(voice.invoice),{status:'PAID',paidAt:new Date()})
    assert.equal((await state('voice')).active,false)
    assert.equal((await state('voice')).waiting,true)
    user=admin
    assert.equal((await post({...grant,receipt:voice.invoice})).status,200)
    user=student
    const first=await state('voice')
    assert.equal(first.active,true)
    assert.equal(await voicePermission(),'member')
    registrations=[]
    assert.equal(await voicePermission(),null)
    assert.equal((await post({...buy,plan:'voice'})).status,403)
    assert.equal((await state('voice')).canBuy,false)
    registrations=[{status:'EXPIRED'}]
    assert.equal(await voicePermission(),null)
    assert.equal((await state('library')).canBuy,false)
    registrations.push({status:'CERTIFIED'})
    assert.equal(await voicePermission(),'member')
    registrations=[{status:'ACTIVE'}]
    user=admin
    await post({...grant,enabled:false})
    user=student
    assert.equal((await state('voice')).active,false)
    user=admin
    await post({...grant,receipt:voice.invoice})
    user=student
    assert.equal((await state('voice')).until,first.until)
    bills.get(voice.invoice).status='REFUNDED'
    assert.equal((await state('voice')).active,false)
    user=admin
    await post({...grant,manual:true})
    user=student
    assert.equal((await state('voice')).active,true)
    user=admin
    await post({...grant,enabled:false})
    user=student
    assert.equal((await state('voice')).active,false)
  `])
  if (result.exitCode) throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
