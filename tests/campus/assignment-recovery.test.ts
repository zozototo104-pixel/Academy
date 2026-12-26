import {expect,test} from 'bun:test'
import {assignmentRecovery} from '../../src/components/campus/assignment-recovery'

const saved={scope:'owned',value:'official',revision:4}
const local=JSON.stringify({scope:'owned',text:'offline',base:4})

test('unsent work resumes only against its own server revision, including intentional deletion',()=>{
  expect(assignmentRecovery(local,saved)).toEqual({text:'offline',restored:true})
  expect(assignmentRecovery(local.replace('offline',''),saved)).toEqual({text:'',restored:true})
  expect(assignmentRecovery(local,{...saved,scope:'another'})).toEqual({text:'official'})
  expect(assignmentRecovery(local,{...saved,value:'offline',revision:5})).toEqual({text:'offline'})
})
test('a concurrent or legacy draft requires a choice without replacing either version',()=>{
  expect(assignmentRecovery(local,{...saved,revision:5})).toEqual({text:'official',alternative:'offline'})
  expect(assignmentRecovery(null,saved,'legacy')).toEqual({text:'official',alternative:'legacy'})
  expect(assignmentRecovery('{',saved)).toEqual({text:'official'})
})
