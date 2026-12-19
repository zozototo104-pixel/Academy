import {test,expect} from "bun:test"
import {excerpts} from "../../src/lib/campus-reader"

test("librarian cites matching pages and refuses unmatched guesses",()=>{
  const pages=[{page:3,text:"إدارة الوقت"}, {page:6,text:"أهمية إدارة المشاريع في المؤسسة"}]
  expect(excerpts(pages,"ما هي اداره المشاريع؟")[0].page).toBe(6)
  expect(excerpts(pages,"علوم الفضاء")).toEqual([])
})

test("campus management, tickets and prompts are scoped to the session",()=>{
  const result=Bun.spawnSync([process.execPath,"-e",`
    import {mock} from "bun:test"
    import assert from "node:assert/strict"
    import {NextRequest} from "next/server"
    const store=new Map(), tickets=[], notes=[], mails=[]
    let user=null
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/mail',()=>({makeBasicEmailHtml:(t,b,l)=>b+l,sendMail:async m=>{mails.push(m);return {ok:true}}}))
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>user}))
    mock.module('@/lib/db',()=>({db:{$transaction:async run=>run({
      humanHandoffRequest:{updateMany:async({where})=>({count:where.source==='CAMPUS'&&where.id==='1'?1:0})},
      campusTicketReply:{upsert:async({create})=>{tickets[0].campusReply=create}}
    }),setting:{
      findMany:async()=>Array.from(store.values()),
      upsert:async({create})=>store.set(create.key,create)
    },user:{findMany:async()=>[{id:'admin1',email:'a@x.test'},{id:'admin2',email:'b@x.test'}]},
      notification:{createMany:async({data})=>notes.push(...data),create:async({data})=>notes.push(data)},
      emailLog:{create:async()=>({})},
      humanHandoffRequest:{
      findFirst:async({where})=>tickets.find(t=>t.source===where.source)?{requesterId:tickets[0].requesterId,subject:tickets[0].subject}:null,
      create:async({data})=>{tickets.push(data);return {id:'1'}},
      findMany:async({where})=>tickets.filter(t=>t.source===where.source&&(!where.requesterId||t.requesterId===where.requesterId))
    }}}))
    const {GET,POST}=await import('./src/app/api/campus/hub/route')
    const path='https://academy.test/api/campus/hub'
    const get=async(s='')=>GET(new NextRequest(path+s))
    const post=(body,site='same-origin')=>POST(new NextRequest(path,{method:'POST',headers:{'sec-fetch-site':site,'content-type':'application/json'},body:JSON.stringify({desk:'support',...body})}))
    const profile={action:'profile',voiceGender:'male',name:'support',instructions:'PRIVATE',ai:false,voice:false,faq:[]}
    const ticket={action:'ticket',message:'hello',requesterId:'victim'}
    assert.equal((await post(ticket)).status,401)
    user={id:'a',role:'STUDENT',emailVerifiedAt:new Date()}
    assert.equal((await post(profile)).status,403)
    assert.equal((await post(ticket)).status,200)
    assert.equal(tickets[0].requesterId,'a')
    assert.equal(notes.length,2)
    assert.equal(mails.length,1)
    assert.deepEqual(mails[0].to,['a@x.test','b@x.test'])
    assert.equal((await post({action:'ticket',message:'  '})).status,400)
    user={id:'u2',role:'STUDENT'}
    assert.equal((await post(ticket)).status,400)
    user={id:'sup',role:'SUPERVISOR',name:'S',email:'s@x.test'}
    assert.equal((await post(ticket)).status,200)
    user={id:'a',role:'STUDENT',emailVerifiedAt:new Date()}
    const response={action:'reply',id:'1',message:'Private answer'}
    assert.equal((await post(response)).status,403)
    user={...user,id:'b'}
    assert.equal((await get('?admin=1')).status,403)
    assert.equal((await (await get()).json()).tickets.length,0)
    user={...user,role:'ADMIN'}
    assert.equal((await post(profile,'cross-site')).status,403)
    assert.equal((await post(profile)).status,200)
    assert.equal((await (await get('?admin=1')).json()).profiles.support.voiceGender,'male')
    assert.equal((await (await get('?admin=1')).json()).tickets.length,1)
    assert.equal((await post(response)).status,200)
    assert.ok(notes.some(n=>n.userId==='a'&&n.title.includes('رد الإدارة')))
    user={id:'b',role:'STUDENT'}
    assert.equal((await (await get()).json()).tickets.length,0)
    user={id:'a',role:'STUDENT',emailVerifiedAt:new Date()}
    assert.equal((await (await get()).json()).tickets[0].campusReply.body,'Private answer')
    assert.equal((await post({...ticket,desk:'alumni'})).status,200)
    assert.equal(tickets[2].sourceRef,'alumni')
    user=null
    const publicData=await (await get()).json()
    assert.equal(publicData.profiles.support.instructions,'')
    assert.equal(publicData.profiles.support.voice,false)
    assert.equal(publicData.tickets.length,0)
  `])
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
