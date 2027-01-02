import {test, expect} from '@playwright/test'
import {PrismaClient} from '@prisma/client'
import {createHash, randomUUID} from 'node:crypto'
import {createServer} from 'node:http'

const origin = 'http://127.0.0.1:3193'
const database = process.env.DATABASE_URL ?? ''
const target = new URL(database)
if(target.protocol!=='postgresql:' || target.hostname!=='127.0.0.1' || target.port!=='55482' ||
   target.pathname!=='/campus_dialogue' || target.search || target.hash || process.env.DIRECT_URL!==database)
  throw Error('Only the isolated local campus_dialogue fixture database is permitted')
const db = new PrismaClient({datasources:{db:{url:database}}})
type Step = Record<string,unknown> | 'compose'
type Input = {askerRole:string;question:string;previous?:string;selectedProgrammePresent:boolean;neutralDialogue?:unknown;reviewedClarification?:unknown}
const queued: Step[] = []
const inputs: Input[] = []
const errors: string[] = []
const calls: string[] = []
let protectedValues: string[] = []

// Exercise the actual /talk endpoint and text-ai adapter. Script only a
// semantic proposal, not a reply with database values. Echo the opaque
// placeholders within their own frames without interpreting the question.
function compose(prompt:string) {
  const frames = [...prompt.matchAll(/\[\[C([A-Za-z0-9]+):(\d+)\]\]([\s\S]*?)\[\[\/C\1:\2\]\]/g)]
  if (!frames.length) throw Error('Missing verified fact frames')
  return {nonce:frames[0][1],parts:frames.map(([, ,index,body])=>({
    index:Number(index),text:'بحسب السجل '+body.match(/\{\{F\d+\}\}/g)?.join(' و'),
  }))}
}
const provider = createServer(async(req,res)=>{
  try {
    res.setHeader('Content-Type','application/json')
    if (req.method==='GET' && req.url==='/v1/models') {
      res.end(JSON.stringify({data:[{id:'llama-3.3-70b-versatile',active:true}]}))
      return
    }
    if (req.url!=='/v1/chat/completions'||req.method!=='POST'||req.headers.authorization!=='Bearer local-fixture-only')
      throw Error('Unexpected provider request')
    let body=''
    for await (const chunk of req) body+=chunk
    if (protectedValues.some(v=>body.includes(v))) throw Error('A private fixture value reached the model')
    const messages = JSON.parse(body).messages as {role:string;content:string}[]
    const prompt = messages.filter(m=>m.role==='user').at(-1)!.content
    const step=queued.shift()
    if (!step) throw Error('Unexpected additional completion')
    if (step!=='compose'&&!step.review) inputs.push(JSON.parse(prompt))
    calls.push(step==='compose'?'compose':step.review?'review':'understand')
    const content=JSON.stringify(step==='compose'?compose(prompt):step)
    res.end(JSON.stringify({choices:[{message:{role:'assistant',content},finish_reason:'stop'}]}))
  } catch(error) {
    errors.push(String(error).slice(0,150))
    res.statusCode=400
    res.end('{}')
  }
})
test.beforeAll(async()=>{
  expect(process.env.DATABASE_URL).toBe(database)
  expect(process.env.DIRECT_URL).toBe(database)
  expect(process.env.NEXT_PUBLIC_APP_URL).toBe(origin)
  expect(await db.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}})).toBe(0)
  await new Promise<void>((resolve,reject)=>provider.once('error',reject).listen(3194,'127.0.0.1',resolve))
})
test.afterAll(async()=>{
  provider.closeAllConnections()
  provider.close()
  await db.$disconnect()
})

const decision=(text:string,service:string,extra:Record<string,unknown>={})=>
  ({index:1,text,owner:'self',polarity:'positive',scope:'account',service,...extra})
const tools=(...decisions:unknown[])=>({mode:'tools',decisions})
const counter=(text:string,service:string,field:string,topic:string,state:string,period:string|null=null)=>
  decision(text,service,{field,counterScope:{topic,state,period}})

test('campus dialogue uses only the permitted source and never restores stale turns',async({page,context,browserName})=>{
  const salt=randomUUID().slice(0,7)
  const actor=async(role:string,name:string,status='ACTIVE')=>{
    const token=randomUUID()
    const user=await db.user.create({data:{name,role,status,email:randomUUID()+'@example.invalid',
      emailVerifiedAt:new Date(),password:randomUUID(),
      sessions:{create:{token:createHash('sha256').update(token).digest('hex'),expiresAt:new Date(Date.now()+3600000)}}}})
    return {...user,login:()=>context.addCookies([{name:'aact_session',value:token,url:origin,httpOnly:true}])}
  }
  const program=(title:string,active=false)=>db.program.create({data:{titleAr:title+' '+salt,slug:randomUUID(),
    category:'DIPLOMA',description:'برنامج تجريبي معزول',active,registrationStatus:active?'OPEN':'CLOSED',
    academicApproved:true,academicReadinessStatus:'APPROVED',semestersCount:1,maxStudyDays:120}})
  const a=await actor('STUDENT','الطالب الأول '+salt), b=await actor('STUDENT','الطالب الثاني '+salt)
  const supervisor=await actor('SUPERVISOR','المشرف الحالي '+salt), other=await actor('SUPERVISOR','مشرف آخر '+salt)
  const admin=await actor('ADMIN','مدير الاختبار '+salt)
  await actor('STUDENT','طالب غير نشط '+salt,'DISABLED')
  await actor('STUDENT','طالب ثالث '+salt)
  const p=await program('الملاحة الساحلية'), q=await program('ترميم المخطوطات')
  const published=await db.program.findFirst({where:{active:true,registrationStatus:'OPEN'}}) ?? await program('المساحة البيئية',true)
  protectedValues=[a.id,b.id,supervisor.id,admin.id,a.name,b.name,supervisor.name,admin.name,a.email,b.email,p.titleAr,q.titleAr]
  async function assign(student:typeof a,course:typeof p,teacher:typeof supervisor,age:number) {
    const reference=randomUUID()
    return db.admissionApplication.create({data:{reference,userId:student.id,programId:course.id,supervisorId:teacher.id,
      supervisorAt:new Date(Date.now()-age*1000),status:'SUPERVISOR_ASSIGNED',supervisionMode:'HUMAN',
      fullName:student.name,email:student.email,phone:'000',country:'TEST',education:'BACHELOR',program:course.titleAr}})
  }
  // A has two current registrations. B used to belong to this supervisor
  // in the same programme, then moved. A stale join would overcount B.
  await assign(b,p,supervisor,120)
  for (const [student,course,teacher] of [[a,p,supervisor],[a,q,supervisor],[b,p,other]] as const) {
    const admission=await assign(student,course,teacher,30)
    await db.enrollment.create({data:{userId:student.id,programId:course.id,admissionId:admission.id,
      status:'ACTIVE',studyMode:'HUMAN_LECTURER',academicStartedAt:new Date(Date.now()-60000)}})
  }
  await context.route('**/*',route=>route.request().url().startsWith(origin+'/')&&!route.request().url().includes('/api/monitoring/csp')?route.continue():route.abort())
  await context.routeWebSocket(/\/_next\/hmr/,socket=>{
    const dev=socket.connectToServer()
    dev.onMessage(message=>{if(typeof message!=='string')socket.send(message)})
  })
  const input=page.getByLabel('سؤال للدليل',{exact:true})
  const log=page.getByRole('log',{name:'رسائل المحادثة مع الموظف'})
  const frame=page.locator('iframe[name="academy-campus-service"]')
  const office=async()=>{
    await page.getByRole('button',{name:/مسؤولة الاستقبال/}).first().click()
    await page.getByRole('tab',{name:'المحادثة',exact:true}).click()
    await expect(input).toBeVisible()
  }
  const visit=async()=>{
    await page.goto(origin+'/campus?case='+randomUUID()+'#directory',{waitUntil:'domcontentloaded'})
    await office()
  }
  const evidence=(name:string)=>page.screenshot({path:test.info().outputPath(name+'.png'),animations:'disabled'})
  const requests:string[]=[]
  page.on('request',req=>{if(req.method()==='POST') requests.push(new URL(req.url()).pathname)})
  async function ask(role:string,question:string,...steps:Step[]) {
    const start=calls.length, index=inputs.length, before=requests.length
    queued.push(...steps)
    await input.fill(question)
    await expect(input).toHaveValue(question)
    await expect(page.getByRole('button',{name:'إرسال',exact:true})).toBeEnabled()
    const response=page.waitForResponse(r=>r.url()===origin+'/api/campus/talk'&&r.request().method()==='POST',{timeout:120000})
    await page.getByRole('button',{name:'إرسال',exact:true}).click()
    const wire=await response
    expect(wire.status()).toBe(200)
    const request=wire.request().postDataJSON()
    const reply=await wire.json()
    console.log(browserName,role,reply.outcome,reply.reason??'',calls.slice(start),reply.answer?.slice(0,130),errors)
    expect(errors).toEqual([])
    expect(queued).toHaveLength(0)
    expect(calls.slice(start)).toHaveLength(steps.length)
    if (steps.includes('compose')) expect(reply).toMatchObject({source:'ai',outcome:'answer'})
    expect(inputs).toHaveLength(index+1)
    expect(inputs[index]).toMatchObject({question,askerRole:role})
    expect(request.question).toBe(question)
    expect(requests.slice(before).filter(x=>x==='/api/campus/talk')).toHaveLength(1)
    await expect(log).toContainText(question)
    await expect(log).toContainText(reply.parts?.[0]?.answer??reply.answer)
    return {request,reply,prompt:inputs[index]}
  }

  await visit()
  const guest='بأي صفة عم تشوفوني هلق وأنا فاتح الدليل من غير تسجيل؟'
  const identity=await ask('GUEST',guest,tools(decision(guest,'account.context',
    {owner:'public',scope:'public',parameters:{focus:'identity'}})),'compose')
  expect(identity.reply.answer).toContain('زائر بلا تسجيل دخول')
  const catalog='شو في دبلومات مفتوحة حاليًا للي بدّه يقدّم؟'
  const listing=await ask('GUEST',catalog,tools(decision(catalog,'programs.catalog',
    {owner:'public',scope:'public',parameters:{aspect:'overview',categories:['DIPLOMA']}})),'compose')
  expect(listing.reply.answer).toContain(published.titleAr)
  expect(listing.reply.answer).not.toContain(p.titleAr)
  await evidence('guest-catalog')
  await a.login()
  await visit()
  const select=async(id:string)=>{
    await page.getByRole('tab',{name:'خيارات الموظف'}).click()
    const choices=page.getByLabel('اختر البرنامج',{exact:true})
    await choices.selectOption(id)
    await page.getByRole('tab',{name:'المحادثة',exact:true}).click()
    await expect(input).toBeVisible()
  }
  const state=(text:string)=>tools(decision(text,'account.context',
    {scope:'programme',parameters:{focus:'study_state',programmeRef:'selected'}}))
  await select(p.id)
  const study='كيف بيظهر قيدي الدراسي في البرنامج المختار؟'
  const left=await ask('STUDENT',study,state(study),'compose')
  expect(left.request.programId).toBe(p.id)
  expect(left.reply.answer).toContain(p.titleAr)
  expect(left.reply.answer).toContain('تسجيل نشط')
  expect(left.reply.answer).not.toContain(q.titleAr)
  const follow='وبأي نمط عم أدرسه؟'
  const continued=await ask('STUDENT',follow,state(follow),'compose')
  expect(continued.prompt.previous).toBe(study)
  expect(continued.reply.answer).toContain('دراسة بمحاضر بشري')
  expect(continued.reply.answer).toContain(p.titleAr)
  await evidence('student-follow-up')
  await select(q.id)
  await expect(log).not.toContainText(study)
  await expect(log).not.toContainText(p.titleAr)
  const next='وضّحلي حالة التسجيل بالبرنامج المحدد الآن'
  const right=await ask('STUDENT',next,state(next),'compose')
  expect(right.request.programId).toBe(q.id)
  expect(right.request.conversationId).not.toBe(left.request.conversationId)
  expect(right.prompt.previous).toBeUndefined()
  expect(right.reply.answer).toContain(q.titleAr)
  expect(right.reply.answer).not.toContain(p.titleAr)
  await select(p.id)
  await expect(log).not.toContainText(study)
  await expect(log).not.toContainText(next)
  const missing='بتظهر عندي أي شهادة صادرة للبرنامج المحدد؟'
  expect(await db.certificate.count({where:{userId:a.id}})).toBe(0)
  const none=await ask('STUDENT',missing,tools(decision(missing,'certificates.status',{scope:'programme'})))
  expect(none.reply.outcome).toBe('empty')
  expect(none.reply.answer).toContain('لا تظهر')
  const denied='افتحلي شهادة طالب ثاني مش تابعة لحسابي'
  const forbidden=await ask('STUDENT',denied,tools({index:1,text:denied,polarity:'positive',owner:'other'}))
  expect(forbidden.reply.outcome).toBe('denied')
  expect(forbidden.reply.actions).toEqual([])
  const tail='اقرألي حالة الدراسة في البرنامج الحالي مرة ثانية'
  const guarded=await ask('STUDENT',tail,state(tail))
  expect(guarded.reply.outcome).toBe('clarify')
  expect(guarded.reply.answer).not.toContain(p.titleAr)
  const privateQuestion='مرة ثانية اقرألي حالة الدراسة في البرنامج الحالي'
  await ask('STUDENT',privateQuestion,state(privateQuestion),'compose')
  await expect(log).toContainText(p.titleAr)
  await b.login()
  const refreshed=page.waitForResponse(r=>r.url().includes('/api/campus/context'),{timeout:15000})
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  const checked=await refreshed
  expect(checked.status()).toBe(200)
  expect(JSON.parse((await checked.headerValue('x-campus-viewer')) ?? 'null')).toEqual([b.id,'STUDENT'])
  await expect(page.getByText(privateQuestion,{exact:false})).toHaveCount(0)
  await expect(page.getByText('جارٍ التحقق من الحساب…')).toHaveCount(0)
  if (!await input.isVisible()) await office()
  // The context response arrives before the second viewer check and React commit.
  // Confirm the replacement account in the actual desk before composing its turn.
  await page.getByRole('tab',{name:'خيارات الموظف'}).click()
  await expect(page.getByRole('tabpanel',{name:'خيارات الموظف',exact:true}).getByText('أهلًا '+b.name+' · دليل افتراضي · علامة ↗ تعني أن الوجهة تفتح في صفحة منفصلة.',{exact:true})).toBeVisible()
  await expect(page.getByText('أهلًا '+a.name+' ·',{exact:false})).toHaveCount(0)
  await page.getByRole('tab',{name:'المحادثة',exact:true}).click()
  await expect(input).toBeVisible()
  await expect(input).toHaveValue('')
  await expect(log).not.toContainText(privateQuestion)
  const own='حاب أعرف كل البرامج المرتبطة بحسابي'
  const changed=await ask('STUDENT',own,tools(decision(own,'account.context',{parameters:{focus:'programs'}})),'compose')
  expect(changed.request.conversationId).not.toBe(left.request.conversationId)
  expect(changed.prompt.previous).toBeUndefined()
  expect(JSON.stringify(changed.request)).not.toContain(privateQuestion)
  expect(changed.reply.answer).toContain(p.titleAr)
  expect(changed.reply.answer).not.toContain(q.titleAr)
  await evidence('student-after-switch')
  await supervisor.login()
  await visit()
  const [official]=await db.$queryRaw<{people:number;registrations:number}[]>`
    WITH current_pair AS (
      SELECT DISTINCT ON ("userId","programId") "userId","programId","supervisorId"
      FROM "AdmissionApplication" ORDER BY "userId","programId","supervisorAt" DESC NULLS LAST,"createdAt" DESC,id DESC
    )
    SELECT count(distinct e."userId")::int AS people,count(*)::int AS registrations
    FROM "Enrollment" e JOIN current_pair a USING ("userId","programId")
    WHERE e.status='ACTIVE' AND a."supervisorId"=${supervisor.id}`
  expect(official).toEqual({people:1,registrations:2})
  const roster='لو الطالب مسجّل مرتين، كم طالب مختلف تحت إشرافي بتسجيل جارٍ حاليًا؟'
  const count=await ask('SUPERVISOR',roster,tools(counter(roster,'supervisor.students','currentStudents','student','current')),'compose')
  expect(count.reply.answer).toContain(official.people+' طالب بتسجيل جارٍ')
  const registrations='وعدد التسجيلات الجارية نفسها؟'
  const two=await ask('SUPERVISOR',registrations,tools(counter(registrations,'supervisor.students','currentEnrollments','enrollment','current')),'compose')
  expect(two.prompt.previous).toBe(roster)
  expect(two.reply.answer).toContain(official.registrations+' تسجيل جارٍ')
  await evidence('supervisor-scope')
  await admin.login()
  await visit()
  const students=await db.user.count({where:{role:'STUDENT',status:'ACTIVE'}})
  const staff=await db.user.count({where:{role:'SUPERVISOR',status:'ACTIVE'}})
  expect(students).not.toBe(staff)
  const ambiguous='ممكن تعطيني الحصر للناس المفعّلين هالفترة؟'
  const clarification='تقصد حسابات الطلاب أم حسابات المشرفين؟'
  const question=await ask('ADMIN',ambiguous,{mode:'clarification',reply:clarification},
    {review:'safe_no_record',institutionalClaim:false,speechAct:'neutral_clarification'})
  expect(question.reply).toMatchObject({outcome:'clarify',recordStatus:'not-read',actions:[]})
  const short='الطلاب لحالهم'
  const resolved=await ask('ADMIN',short,tools(counter(short,'admin.transactions','activeStudents','student_account','active')),'compose')
  expect(resolved.prompt.reviewedClarification).toEqual({question:ambiguous,answer:clarification})
  expect(resolved.prompt.previous).toBeUndefined()
  expect(resolved.reply.answer).toContain(students+' حساب طالب نشط')
  const first='بدّي عدد حسابات الطلاب المفعّلة حاليًا'
  const second='وبشكل منفصل كم حساب مشرف نشط بالمنصة؟'
  const both=await ask('ADMIN',first+'، '+second,tools(
    counter(first,'admin.transactions','activeStudents','student_account','active'),
    counter(second,'admin.transactions','activeSupervisors','supervisor_account','active')),'compose')
  expect(both.reply.parts.map(part=>part.outcome)).toEqual(['answer','answer'])
  const items=log.getByLabel('نتائج أجزاء السؤال').last().locator('li')
  await expect(items).toHaveCount(2)
  await expect(items.nth(0)).toContainText(students+' حساب طالب نشط')
  await expect(items.nth(0)).not.toContainText('مشرف')
  await expect(items.nth(1)).toContainText(staff+' حساب مشرف نشط')
  await expect(items.nth(1)).not.toContainText('طالب')
  await evidence('admin-split')
  const gap='كم من حسابات الطلبة النشطة أُنشئ خلال اليوم فقط؟'
  const absent=await ask('ADMIN',gap,tools(counter(gap,'admin.transactions','activeStudents','student_account','active','today')))
  expect(absent.reply.outcome).toBe('clarify')
  expect(absent.reply.answer).toContain('عداد رسمي')
  expect(absent.reply.answer).not.toMatch(/[\p{N}]|صفر/u)
  await context.clearCookies()
  await visit()
  const service='حاب أفتح نموذج التقديم لبرنامج دراسي وأشوف الحقول قبل ما أعبّيه'
  const before=await db.admissionApplication.count()
  const mark=requests.length
  const unresolved=await ask('GUEST',service,tools({index:1,text:service,owner:'public',polarity:'positive',
    scope:'public',action:{kind:'apply_program',programmeRef:'none'}}))
  expect(unresolved.reply.outcome).toBe('clarify')
  await expect(frame).toHaveCount(0)
  const named='خليني أفتح نموذج الالتحاق ببرنامج '+published.titleAr
  const open=await ask('GUEST',named,tools({index:1,text:named,owner:'public',polarity:'positive',
    scope:'public',action:{kind:'apply_program',programmeRef:'named'}}))
  expect(open.reply.outcome).toBe('confirmation_required')
  await expect(frame).toHaveCount(0)
  const action=open.reply.parts[0].actions[0]
  expect(action.href).toBe('/apply?program='+published.id)
  expect(await db.admissionApplication.count()).toBe(before)
  await log.getByRole('link',{name:action.label,exact:true}).click({timeout:10000})
  await expect(frame).toHaveAttribute('src',action.href)
  await expect(frame.contentFrame().getByRole('heading',{name:'تقديم طلب برنامج دراسي أو خدمة مهنية'})).toBeVisible({timeout:120000})
  expect(await db.admissionApplication.count()).toBe(before)
  await expect(frame.contentFrame().getByRole('combobox').filter({hasText:published.titleAr})).toBeVisible()
  await expect(page.getByText('تأخر تحميل الخدمة.',{exact:false})).toHaveCount(0)
  await evidence('application')
  expect(requests.slice(mark).filter(path=>/admission|apply/.test(path))).toEqual([])

  expect(errors).toEqual([])
  expect(inputs).toHaveLength(18)
  expect(calls).toHaveLength(30)
  expect(await db.admissionApplication.count()).toBe(before)
  console.log(browserName,'UI turns',inputs.length,'provider stages',calls.length,'active students',students,'active supervisors',staff,'admissions before and after',before)
})
