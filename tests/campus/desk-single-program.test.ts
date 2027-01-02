import {test,expect} from 'bun:test'

for (const desk of ['reception','admissions-officer','finance-scholarships']) {
  for (const [next,timing] of [['p2','late'],['p1','late'],['p2','early'],['p1','early']]) {
    test(desk+' '+timing+' reply, sole programme p1 -> '+next,()=>{
      const run=Bun.spawnSync([process.execPath,'-e',String.raw`
import {mock} from 'bun:test'
import assert from 'node:assert/strict'
import {DOMImplementation} from '@xmldom/xmldom'
import {createElement,act,useRef} from 'react'
const doc=new DOMImplementation().createDocument(null,'html',null)
const win=Object.assign(new EventTarget(),{document:doc,HTMLIFrameElement:class{},setTimeout,clearTimeout})
Object.assign(globalThis,{window:win,document:doc,IS_REACT_ACT_ENVIRONMENT:true})
const element=doc.createElement('div')
Object.assign(Object.getPrototypeOf(element),{addEventListener(){},removeEventListener(){},getBoundingClientRect(){return {top:0}},focus(){}})
const make=doc.createElement.bind(doc)
doc.createElement=name=>Object.assign(make(name),{style:{}})
Object.assign(doc,{defaultView:win,addEventListener(){},removeEventListener(){}})
doc.documentElement.appendChild(element)
const {createRoot}=await import('react-dom/client')
const base='./src/components/campus/'
for(const [name,symbol] of Object.entries({CampusHub:'Review',CampusCall:'default',CampusAcademic:'AcademicAnswer',CampusPass:'CampusPass',CampusSchedule:'CampusSchedule'})){
  mock.module(base+name,()=>({[symbol]:()=>null,track:()=>{}}))
}
const {CampusDesk,useVisitData}=await import('./src/components/campus/CampusDesk')
const preview=await Bun.file(base+'CampusPreview.tsx').text()
// Use the actual selection expressions and JSX key, without loading the 3D scene.
const selection=preview.match(/const program = data\?\.programs\.length[^;]+;/)[0]
const greeting=preview.match(/const greetingProgram = [^;]+;/)[0]
const key=preview.match(/key=\{(JSON\.stringify\(\[dialogueGeneration,[^}]+)\} desk=/)[1]
const bind=new Function('data','talkingTo','dialogueGeneration','programId','topicId',
  selection+greeting+'return {program,key:'+key+'}')
const {DESK:id,NEXT:next,TIMING:timing}=process.env
let current='p1',retry,settle,signal,active
const sent=[],unexpected=[]
globalThis.fetch=async (url,opts)=>{
  if(url==='/api/auth/me')return Response.json({user:{id:'fixture',role:'STUDENT'}})
  if(url==='/api/campus/context')return Response.json({name:'Test',role:'STUDENT',cards:[],programs:[{id:current,title:current}]},
    {headers:{'X-Campus-Viewer':'["fixture","STUDENT"]'}})
  if(url==='/api/campus/talk'){
    sent.push(JSON.parse(opts.body).programId)
    signal=opts.signal
    return new Promise(resolve=>{settle=()=>resolve(Response.json({answer:'P1-ANSWER',source:'records',outcome:'answer',
      actions:[{href:'/dashboard?tab=supervision',label:'P1-ACTION'}]}))})
  }
  unexpected.push(url)
  throw Error('Unexpected request')
}
const noop=()=>{}
function PreviewBoundary(){
  const visit=useVisitData(useRef(null),noop)
  retry=visit.retry
  const {data,dialogueGeneration,checkingService}=visit
  if(!data)return null
  active=data.programs[0].id
  return createElement(CampusDesk,{...bind(data,{id},dialogueGeneration,'',null),desk:id,data,checkingService,
    initialQuestion:'ما وضع برنامجي؟',move:noop,canWalk:false,openService:noop,verifyReplyAction:noop})
}
const root=createRoot(element)
await act(async()=>{root.render(createElement(PreviewBoundary))})
const form=element.getElementsByTagName('form')[0]
const props=Object.keys(form).find(k=>k.startsWith('__reactProps'))
await act(async()=>{form[props].onSubmit({preventDefault:noop})})
assert.deepEqual(sent,['p1'])
const early=process.env.TIMING==='early'
if(early){
  await act(async()=>{settle()})
  assert.ok(element.textContent.includes('P1-ANSWER') && element.textContent.includes('P1-ACTION'))
}
current=next
await act(async()=>{retry()})
assert.equal(active,next)
if(!early)await act(async()=>{settle()})
const observed=[element.textContent.includes('P1-ANSWER'),element.textContent.includes('P1-ACTION'),signal.aborted]
await act(async()=>root.unmount())
assert.deepEqual(unexpected,[])
assert.deepEqual(sent,['p1'])
assert.deepEqual(observed,[next==='p1',next==='p1',!early && next!=='p1'],'[answer, action, aborted]')
`],{env:{PATH:process.env.PATH,NODE_ENV:'test',DESK:desk,NEXT:next,TIMING:timing},stderr:'pipe'})
      expect(run.exitCode,run.stderr.toString()).toBe(0)
    })
  }
}
