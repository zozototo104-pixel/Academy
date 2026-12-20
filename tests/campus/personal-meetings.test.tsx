import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'bun:test'
import type { CampusContext, CampusProgram } from '../../src/lib/campus-context'
import { studentSchedule, type ScheduleEntry } from '../../src/lib/campus-schedule'
import { answerCampusQuestion } from '../../src/lib/campus-talk'
import { CampusSchedule } from '../../src/components/campus/CampusSchedule'
import { serviceSource } from '../../src/components/campus/CampusService'

const invitation:ScheduleEntry = {
  kind:'دعوة شخصية', startsAt:'2032-10-01T09:00:00Z', detail:'اللقاء الخاص مع الدكتور', label:'دخول اللقاء', href:'/campus/meeting/claimed/mine',
}
const office:ScheduleEntry = {
  kind:'موعد إشراف', startsAt:'2032-10-01T10:00:00Z', detail:'موعد مؤكد مع مشرف البرنامج',
  label:'فتح الإشراف',href:'/dashboard/program/self?tab=supervision&campusMeeting=1',
}
const program:CampusProgram = { id:'self',title:'دبلوم',supervisor:'مشرف',state:'active',studyMode:'AI_SELF_STUDY',humanSupervisor:true,lectures:false,officeAppointment:office }
const context:CampusContext = {name:'QA',role:'STUDENT',programs:[program],personalMeetings:[invitation],cards:[
  {desk:'lecturer',title:'محاضرة برنامج آخر',detail:'سرّي',programId:'other',sessionId:'L',startsAt:invitation.startsAt,label:'فتح المحاضرات',href:'/campus/lectures/other'}
]}

test('self-study can receive an individual invitation without acquiring a cohort lecture',()=>{
  for (const question of ['هل عندي لقاء مباشر مع الدكتور؟','شو عندي محاضرات؟']) {
    const result=answerCampusQuestion({desk:'lecturer',programId:'self',question},context)
    expect(result?.answer).toContain(invitation.detail)
    expect(result?.schedule).toEqual([invitation,office])
    expect(JSON.stringify(result)).not.toContain('سرّي')
    expect(serviceSource(result!.actions![0].href)).toBe(invitation.href)
  }
  for (const suffix of ['?userId=other','/extra','#token','%2fextra']) expect(serviceSource(invitation.href+suffix)).toBeNull()
  expect(serviceSource('/campus/meeting/raw-token')).toBeNull()
  expect(studentSchedule({...context,role:'GUEST'},program)).toEqual([])
})

test('one next action, then a folded list, with unconfirmed appointments after confirmed ones',()=>{
  const later={...invitation,startsAt:'2032-10-02T09:00:00Z',href:invitation.href+'2'}
  const rows=studentSchedule({...context,personalMeetings:[later,invitation]},program)
  expect(rows).toEqual([invitation,office,later])
  const html=renderToStaticMarkup(<CampusSchedule rows={rows}/>)
  expect(html.split('<details')[0]).toContain(invitation.detail)
  expect(html.split('<details')[0]).not.toContain(office.detail)
  expect(html).toContain('كل المواعيد (3)')
  expect(html).not.toContain('<details open')
  const unconfirmed={...office,pending:true}
  expect(studentSchedule({...context,personalMeetings:[later]}, {...program,officeAppointment:unconfirmed})).toEqual([later,unconfirmed])
  expect(studentSchedule({...context,personalMeetings:[]},program)).toEqual([office])
  expect(studentSchedule(context,{...program,state:'GRADUATED'})).toEqual([invitation])
})

test('only a currently open program session can offer direct entry',()=>{
  const course={...program,lectures:true,studyMode:'HUMAN_LECTURER',officeAppointment:undefined}
  const rows=studentSchedule({...context,personalMeetings:[],cards:[{...context.cards[0],programId:course.id}]},course)
  const closed=renderToStaticMarkup(<CampusSchedule rows={rows} join={()=>undefined}/>)
  expect(closed).toContain('عرض المحاضرة')
  expect(closed).not.toContain('ادخل قاعة هذا اللقاء')
  const open=renderToStaticMarkup(<CampusSchedule rows={rows} join={id=>id==='L'?()=>{}:undefined}/>)
  expect(open).toContain('ادخل قاعة هذا اللقاء')
  expect(open).not.toContain('عرض المحاضرة')
})
