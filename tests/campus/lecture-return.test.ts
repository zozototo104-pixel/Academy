import {test,expect} from 'bun:test'
import {returningLecture} from '../../src/components/campus/lecture-return'
import type {CampusContext} from '../../src/lib/campus-context'
const student:CampusContext={name:'QA',role:'STUDENT',cards:[],programs:[
  {id:'other',title:'Other',supervisor:null,state:'GRADUATED'},
  {id:'current',title:'Current',supervisor:null,state:'active',studyMode:'HUMAN_LECTURER',lectures:true},
]}
const live={returnKey:'local',programId:'current',id:'one',open:true,endsAt:new Date(Date.now()+600000).toISOString()}
test('return requires the same student calendar, a current meeting and its exact program door',()=>{
  expect(returningLecture('local',[live],student)).toEqual(live)
  for(const change of [{open:false},{endsAt:new Date(0).toISOString()},{endsAt:'invalid'},{programId:'other'},{returnKey:'different'}]){
    expect(returningLecture('local',[{...live,...change}],student)).toBeUndefined()
  }
  for(const role of ['DISABLED','UNVERIFIED','SUPERVISOR','ADMIN','GUEST'])
    expect(returningLecture('local',[live],{...student,role})).toBeUndefined()
  expect(returningLecture('local',[],student)).toBeUndefined()
})
