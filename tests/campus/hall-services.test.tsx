import {expect,test} from 'bun:test'
import {renderToStaticMarkup} from 'react-dom/server'
import {Hall} from '../../src/components/campus/CampusHall'
import type {CampusContext} from '../../src/lib/campus-context'

const noop=()=>{}
const hall=(id:string,data:CampusContext)=>renderToStaticMarkup(
  <Hall id={id} data={data} choose={noop} interest={noop} openService={noop} close={noop} library={noop}/>
)
const program={id:'mine',title:'البرنامج الأول',supervisor:null}
test('both graduate rooms open only the selected completion document',()=>{
  const card={desk:'research',title:'البرنامج الأول',label:'فتح الشهادات',href:'/dashboard?tab=certs'}
  const account:CampusContext={role:'STUDENT',name:'QA',programs:[{...program,state:'GRADUATED'}],cards:[
    {...card,programId:'mine',completionId:'a',detail:'QA-1'},
    {...card,programId:'other',completionId:'b',detail:'QA-2'},
  ]}
  for(const id of ['graduation','alumni']){
    const html=hall(id,account)
    expect(html).toContain('QA-1')
    expect(html).not.toContain('QA-2')
    expect(html.match(/عرض شهادة التخرّج/g)).toHaveLength(1)
    expect(hall(id,{...account,cards:[{...card,programId:'mine',detail:'اعتماد'}]})).not.toContain('عرض شهادة التخرّج')
  }
})
test('the lecture hall offers program services without introductory lessons',()=>{
  const html=hall('lecture-hall',{role:'STUDENT',name:'QA',cards:[],programs:[
    {...program,state:'active',lectures:true,studyMode:'HUMAN_LECTURER'}
  ]})
  expect(html).toContain('المحاضرات المنشورة')
  expect(html).toContain('لقاءاتي مع المشرف')
  expect(html).not.toContain('دروس التعريف')
  expect(html).not.toContain('سجّل الدخول')
})

import {CampusExam} from '../../src/components/campus/CampusExam'
import {directory} from '../../src/components/campus/campus-data'
import {campusSuggestions} from '../../src/lib/campus-suggestions'
import {answerCampusQuestion,parseCampusQuestion} from '../../src/lib/campus-talk'

test('units cannot start from unknown, passed, exhausted or pending rows',()=>{
  const render=(action?:'start'|'resume',detail='')=>renderToStaticMarkup(<CampusExam refresh={noop} data={{
    program:{id:'mine',titleAr:'QA'},enrollmentId:'e',decisionActive:true,semesterExams:[],
    units:[{id:'u',title:'QA',semester:1,examId:'a',examSummary:detail?{detail,action}:undefined}]
  }}/>)
  for(const detail of ['','اجتزت الامتحان','استنفدت المحاولات','النتيجة بانتظار المراجعة']){
    const html=render(undefined,detail)
    expect(html).not.toContain('معاينة اختبار الوحدة')
    expect(html).not.toContain('متابعة المحاولة')
  }
  expect(render('start','متاح')).toContain('معاينة اختبار الوحدة')
  expect(render('resume','بدأت')).toContain('متابعة المحاولة')
})

for(const role of ['ADMIN','SUPERVISOR','GUEST','DISABLED','UNVERIFIED']){
  test('suggested questions follow the role across all desks '+role,()=>{
    const staff=role==='ADMIN'||role==='SUPERVISOR'
    const account:CampusContext={role,name:role==='GUEST'?null:'QA',programs:[],cards:[],admin:role==='ADMIN',staffSummary:staff?'QA 73':undefined}
    for(const desk of directory){
      const questions=campusSuggestions(desk.id,account,undefined,desk.topics.map(t=>t.question))
      expect(questions.length).toBeGreaterThan(0)
      for(const question of questions){
        expect(question).not.toMatch(/مشرفي|دراستي|أنا زائر|محاولة بقيت لي/)
        const parsed=parseCampusQuestion({desk:desk.id,question})
        expect(parsed).toBeTruthy()
        const reply=answerCampusQuestion(parsed!,account)
        expect(reply?.answer.trim()).toBeTruthy()
        if(staff) expect(reply?.answer).not.toContain('QA 73')
      }
    }
  })
}

import {campusDoor} from '../../src/lib/campus-door'
test('no unconfirmed transfer promise or generic admission message after a decision',()=>{
  const applicant={...program,applicantOnly:true,state:'waiting' as const}
  const data={name:'QA',cards:[],programs:[applicant]}
  const waiting=campusDoor('lecture-hall',data,applicant)
  if(waiting.access!=='door')throw Error('expected a door')
  expect(waiting.message).not.toContain('مجان')
  expect(waiting.href).toBe('/apply?tab=track')
  const decided=campusDoor('study-hall',data,{...applicant,state:'pending',note:'تم اعتماد النتيجة'})
  if(decided.access!=='door')throw Error('expected a door')
  expect(decided.message).toContain('تم اعتماد النتيجة')
})

test('meeting room separates the official schedule from an unconfirmed request',()=>{
  const account:CampusContext={role:'STUDENT',name:'QA',cards:[],programs:[
    {...program,state:'active',humanSupervisor:true,supervisor:'مشرف',lectures:true,studyMode:'HUMAN_LECTURER'}
  ]}
  const html=hall('meetings',account)
  expect(html).toContain('عرض مواعيد البرنامج ودخول اللقاء المتاح')
  expect(html).toContain('طلب لقاء مع المشرف')
  for(const p of [{state:'GRADUATED' as const},{humanSupervisor:false},{applicantOnly:true,state:'waiting' as const}]){
    const denied=hall('meetings',{...account,programs:[{...account.programs[0],...p}]})
    expect(denied).not.toContain('دخول اللقاء المتاح')
    expect(denied).not.toContain('مراجعة المستلم')
  }
})

test('booking opens only one assigned line for the chosen program, and only incoming lines for staff',()=>{
  const card={id:'one',program:'mine',name:'Assigned',title:'QA',scope:'advisor',incoming:false,
    mode:'offline' as const,state:'idle',position:0,booking:'confirmed',appointment:'2027-01-10T08:00:00Z',changed:''}
  const other={...card,id:'two',program:'other',name:'Other'}
  const incoming={...card,id:'three',incoming:true,name:'Incoming'}
  const render=(staff:boolean,cards:typeof card[])=>renderToStaticMarkup(
    <Hall id="meetings" data={{role:staff?'SUPERVISOR':'STUDENT',name:'QA',cards:[],programs:[
      {...program,state:'active',humanSupervisor:true,supervisor:'مشرف'}
    ]}} office={{me:'qa',staff,mode:'offline',counts:{},cards}} choose={noop} interest={noop}
      openService={noop} close={noop} library={noop}/>
  )
  const student=render(false,[card,other,incoming])
  expect(student).toContain('Assigned')
  expect(student).toContain('موعد مؤكد')
  expect(student).not.toContain('Other')
  expect(student).not.toContain('Incoming')
  expect(render(false,[card,{...other,program:'mine'}])).not.toContain('Assigned')
  const staff=render(true,[card,incoming,{...other,incoming:true,scope:'admin'}])
  expect(staff).toContain('Incoming')
  expect(staff).not.toContain('Assigned')
  expect(staff).not.toContain('Other')
})

test('semester readiness opens the official review before any attempt and stays hidden on archives',()=>{
  const panel=(archiveMode?:string)=>renderToStaticMarkup(<CampusExam refresh={noop} data={{
    program:{id:'mine',titleAr:'QA'},enrollmentId:'e',decisionActive:true,archiveMode,units:[],
    semesterExams:[{id:'qa-final',title:'اختبار',semester:1,readiness:{readyMarked:false},
      activityWindow:{open:true},tuitionGate:{allowed:true}}]
  }}/>)
  expect(panel()).toContain('/dashboard/program/mine?section=exams')
  expect(panel()).not.toContain('/exam/qa-final')
  expect(panel('GRADUATED')).not.toContain('section=exams')
})
