import { test, expect } from 'bun:test'
import { libraryArrival, stepPosition, insideLibrary, upperSolid, isBlocked } from '../../src/components/campus/campus-data'

test('visitors can walk into the library from the lift and use the map stop', () => {
  let p = {x: 0, z: 3.4}
  for (let i = 0; i < 193; i++) p = stepPosition(p, {x: 1, z: 0}, 1/60, upperSolid)
  expect(insideLibrary(p)).toBe(true)
  expect(isBlocked(libraryArrival, upperSolid)).toBe(false)
  expect(insideLibrary(libraryArrival)).toBe(true)
})

test('anonymous library reads recheck publication and never unlock the program route', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    import {NextRequest} from 'next/server'
    let published=true, criteria, list, flag='', paid=false
    mock.module('@/lib/db',()=>({db:{
      enrollment:{findMany:async()=>[]},
      setting:{findMany:async()=>flag?[{key:bookKey('a'),value:flag}]:[], findUnique:async()=>({value:flag})},
      payment:{findFirst:async()=>({invoiceNo:invoicePrefix('student','library')+'30-id',paidAt:new Date()})},
      book:{findMany:async opts=>{list=opts;return opts.take?[{id:'a',title:'Test'}]:[...Array.from({length:27},(_,i)=>({id:'private'+i})),{id:'a'}]},
        findFirst:async ({where})=>{criteria=where;return published ? {title:'Test',data:'pdf'} : null}},
      program:{findMany:async()=>[]},
      unit:{findFirst:async ({where})=>{criteria=where;return {title:'Unit',content:'[{"body":"Body"}]'}}},
      programStudyGuide:{findFirst:async ({where})=>{criteria=where;return {title:'Guide',overview:'Introduction'}}}
    }}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/learning-material-policy',()=>({publicCurriculumProgram:{active:true},visibleStudyBooks:()=>({})}))
    mock.module('@/lib/storage',()=>({getFileStreamFromStorageOrBase64:async()=>({stream:new Uint8Array([65]),mimeType:'application/pdf'})}))
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>paid?{id:'student',role:'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date()}:null,requireUser:async()=>{throw Error('UNAUTHORIZED')}}))
    mock.module('@/lib/supervisor-scope',()=>({supervisorProgramIds:async()=>[]}))
    const {GET,POST}=await import('./src/app/api/campus/library/route')
    const url='https://academy.test/api/campus/library'
    const send=(kind,action='read',site='same-origin')=>POST(new NextRequest(url,{method:'POST',headers:{
      'content-type':'application/x-www-form-urlencoded','sec-fetch-site':site},body:new URLSearchParams({kind,id:'a',action}).toString()}))
    assert.equal((await GET(new NextRequest(url))).status,200)
    assert(!list.select.data && !list.select.storageKey && !list.select.link)
    assert.equal((await send('book','read','cross-site')).status,403)
    const {bookKey,edition,invoicePrefix}=await import('./src/lib/campus-access')
    assert.equal((await send('book')).status,403)
    flag=edition({data:'old'})
    assert.equal((await send('book')).status,403)
    flag=edition({data:'pdf'})
    const visible=await (await GET(new NextRequest(url))).json()
    assert.deepEqual(list.where.id.in,['a'])
    assert.equal(visible.items[0].readable,true)
    assert.equal(visible.items[0].downloadable,false)
    assert.equal((await send('book','download')).status,403)
    const read=await send('book')
    assert.equal(read.status,200)
    assert.equal(await read.text(),'A')
    assert.match(read.headers.get('content-disposition'),/^inline/)
    assert.deepEqual(list.where.AND[0],{program:criteria.program,OR:criteria.OR})
    assert.equal(criteria.program.active,true)
    assert.equal(criteria.OR[1].learningMilestones.some.releaseCohortId,null)
    paid=true;flag=''
    assert.equal((await send('book','download')).status,403)
    flag='members:'+edition({data:'pdf'})
    assert.match((await send('book','download')).headers.get('content-disposition'),/^attachment/)
    published=false
    assert.equal((await send('book')).status,404)
    const {textEdition}=await import('./src/lib/campus-materials')
    flag=''
    assert.equal((await send('unit')).status,403)
    assert.equal((await send('guide')).status,403)
    flag='members:'+textEdition({title:'Unit',content:'[{"body":"Body"}]'})
    assert.match(await (await send('unit')).text(),/Body/)
    assert.equal(criteria.status,'APPROVED')
    assert.equal(criteria.cohortCurriculumVersionId,null)
    paid=false
    assert.equal((await send('unit')).status,403)
    flag='read:'+textEdition({title:'Guide',overview:'old'})
    assert.equal((await send('guide')).status,403)
    flag='read:'+textEdition({title:'Guide',overview:'Introduction'})
    assert.equal((await send('guide','download')).status,403)
    assert.match(await (await send('guide')).text(),/Introduction/)
    assert.equal(criteria.status,'PUBLISHED')
    paid=false
    const program=await import('./src/app/api/books/[id]/download/route')
    assert.equal((await program.GET(new NextRequest(url),{params:Promise.resolve({id:'a'})})).status,401)
  `])
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
