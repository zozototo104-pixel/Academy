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
    const store=new Map(), tickets=[], notes=[], mails=[], audits=[], inbox=[]
    let recipient={status:'ACTIVE',email:'current-login@x.test',emailVerifiedAt:new Date(),notificationEmail:'current-notice@x.test'}
    let user=null, sessionUser=null, lock=Promise.resolve(), locks=0, failReplyNotice=false
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/mail',()=>({makeBasicEmailHtml:(t,b,l)=>b+l,sendMail:async m=>{mails.push(m);return {ok:true}}}))
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>user,getSessionUserForStatus:async()=>sessionUser}))
    mock.module('@/lib/db',()=>({db:{async $transaction(run){
      let release
      const snapshot=failReplyNotice?{reply:tickets[0]?.campusReply,notes:notes.length}:null
      try{return await run({
      ...this,$queryRaw:async(sql,...values)=>{
        assert.ok(sql.join('?').includes('FOR UPDATE'))
        const wait=lock
        lock=new Promise(resolve=>{release=resolve})
        await wait
        locks++
        return [{id:values[0]}]
      },
      humanHandoffRequest:{...this.humanHandoffRequest,updateMany:async({where})=>({count:where.source==='CAMPUS'&&where.id==='1'?1:0})},
      campusTicketReply:{findUnique:async()=>tickets[0].campusReply,upsert:async({create,update})=>{tickets[0].campusReply=tickets[0].campusReply?{...tickets[0].campusReply,...update}:create}}
    })}catch(error){
      if(snapshot){tickets[0].campusReply=snapshot.reply;notes.length=snapshot.notes}
      throw error
    }finally{release?.()}},setting:{
      findMany:async()=>Array.from(store.values()),
      upsert:async({create})=>store.set(create.key,create)
    },user:{findUnique:async({where})=>where.id==='a'?recipient:null,findMany:async()=>[{id:'admin1',email:'a@x.test'},{id:'admin2',email:'b@x.test'}]},
      notification:{createMany:async({data})=>notes.push(...data),create:async({data})=>{
        if(failReplyNotice&&data.title==='رد الإدارة على طلبك بالمقر')throw Error('injected reply notification write failure')
        notes.push(data)
      }},
      emailLog:{create:async()=>({})},
      contactMessage:{create:async({data})=>{inbox.push(data);return {id:'c'+inbox.length}},update:async({where,data})=>{inbox[Number(where.id.slice(1))-1].message=data.message}},
      auditLog:{create:async({data})=>{audits.push(data);return {}}},
      humanHandoffRequest:{
      findFirst:async({where})=>{
        if(where.id){const t=tickets.find(t=>t.id===where.id&&t.source===where.source);return t?{requesterId:t.requesterId,subject:t.subject,email:t.email}:null}
        const t=tickets.find(t=>t.source===where.source&&t.sourceRef===where.sourceRef&&(!where.requesterId||t.requesterId===where.requesterId)&&['NEW','IN_PROGRESS'].includes(t.status))
        return t?{id:t.id,message:t.message,contactMessageId:t.contactMessageId}:null},
      create:async({data})=>{const row={...data,id:String(tickets.length+1)};tickets.push(row);return {id:row.id}},update:async({where,data})=>{Object.assign(tickets.find(t=>t.id===where.id),data)},
      findMany:async({where})=>tickets.filter(t=>t.source===where.source&&(!where.requesterId||t.requesterId===where.requesterId))
    }}}))
    const {GET,POST}=await import('./src/app/api/campus/hub/route')
    const path='https://academy.test/api/campus/hub'
    const get=async(s='')=>GET(new NextRequest(path+s))
    const post=(body,site='same-origin')=>POST(new NextRequest(path,{method:'POST',headers:{'sec-fetch-site':site,'content-type':'application/json'},body:JSON.stringify({desk:'support',...body})}))
    const profile={action:'profile',voiceGender:'male',name:'support',instructions:'PRIVATE',ai:false,voice:false,faq:[]}
    const ticket={action:'ticket',message:'hello',requesterId:'victim'}
    assert.equal((await post(ticket)).status,401)
    user={id:'a',role:'STUDENT',name:'A',email:'student@x.test',emailVerifiedAt:new Date()}
    assert.equal((await post(profile)).status,403)
    const paired=await Promise.all([post(ticket),post(ticket)])
    assert.ok(paired.every(response=>response.status===200))
    const bodies=await Promise.all(paired.map(response=>response.json()))
    assert.equal(bodies[0].id,bodies[1].id)
    assert.equal(bodies.filter(body=>body.duplicate).length,1)
    assert.equal(locks,2)
    assert.equal(tickets[0].requesterId,'a')
    assert.equal(notes.length,2)
    assert.equal(mails.length,1)
    assert.deepEqual(mails[0].to,['a@x.test','b@x.test'])
    assert.equal(inbox.length,1)
    assert.equal(audits.length,1)
    // Same requester at the same desk while open: no duplicate, no new alert.
    const dup=await (await post(ticket)).json()
    assert.equal(dup.id,'1')
    assert.equal(dup.duplicate,true)
    assert.equal(tickets.length,1)
    assert.equal(notes.length,2)
    assert.equal(mails.length,1)
    // A different follow-up on the open ticket is appended and re-notified.
    const follow=await (await post({action:'ticket',message:'second detail'})).json()
    assert.equal(follow.duplicate,true)
    assert.equal(tickets.length,1)
    assert.ok(tickets[0].message.includes('متابعة من صاحب الطلب'))
    assert.ok(tickets[0].message.includes('second detail'))
    assert.equal(notes.length,4)
    assert.equal(mails.length,2)
    assert.ok(audits.some(a=>a.action==='HUMAN_HANDOFF_FOLLOW_UP'))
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
    assert.equal((await (await get('?admin=1')).json()).tickets.length,2)
    const mailsBeforeReply=mails.length
    const notesBeforeReply=notes.length
    failReplyNotice=true
    assert.equal((await post(response)).status,503)
    assert.equal(tickets[0].campusReply,undefined)
    assert.equal(notes.length,notesBeforeReply)
    assert.equal(mails.length,mailsBeforeReply)
    failReplyNotice=false
    assert.equal((await post(response)).status,200)
    assert.equal(notes.length,notesBeforeReply+1)
    assert.ok(notes.some(n=>n.userId==='a'&&n.title.includes('رد الإدارة')))
    assert.equal(mails.length,mailsBeforeReply+1)
    assert.equal(mails.at(-1).to,'current-notice@x.test')
    assert.ok(!JSON.stringify(mails.at(-1)).includes('Private answer'))
    assert.ok(!JSON.stringify(mails.at(-1)).includes(tickets[0].subject))
    const beforeRetry=notes.length
    assert.equal((await (await post(response)).json()).duplicate,true)
    assert.equal(notes.length,beforeRetry)
    assert.equal(mails.length,mailsBeforeReply+1)
    recipient={...recipient,notificationEmail:null,emailVerifiedAt:null}
    assert.equal((await post({action:'reply',id:'1',message:'Second answer'})).status,200)
    assert.equal(mails.length,mailsBeforeReply+1)
    assert.ok(tickets[0].campusReply.body.includes('Private answer'))
    assert.ok(tickets[0].campusReply.body.includes('Second answer'))
    recipient={...recipient,emailVerifiedAt:new Date()}
    assert.equal((await post({action:'reply',id:'1',message:'Third answer'})).status,200)
    assert.equal(mails.at(-1).to,'current-login@x.test')
    assert.ok(!JSON.stringify(mails.at(-1)).includes('Third answer'))
    user={id:'b',role:'STUDENT'}
    assert.equal((await (await get()).json()).tickets.length,0)
    user={id:'a',role:'STUDENT',emailVerifiedAt:new Date()}
    assert.ok((await (await get()).json()).tickets[0].campusReply.body.includes('Second answer'))
    assert.equal((await post({...ticket,desk:'alumni'})).status,200)
    assert.equal(tickets[2].sourceRef,'alumni')
    user=null
    sessionUser={id:'suspended',status:'DISABLED'}
    const suspended=await post(ticket)
    assert.equal(suspended.status,403)
    assert.ok((await suspended.json()).error.includes('حسابك موقوف'))
    sessionUser=null
    assert.equal((await post({action:'event',event:'payment'})).status,403)
    const publicData=await (await get()).json()
    assert.equal(publicData.profiles.support.instructions,'')
    assert.equal(publicData.profiles.support.voice,false)
    assert.equal(publicData.tickets.length,0)
  `])
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
