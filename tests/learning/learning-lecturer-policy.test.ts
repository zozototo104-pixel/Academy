import {describe,expect,test} from 'bun:test'
import {learningMaterialScope,canReceiveAsLecturer} from '../../src/lib/learning-lecturer-policy'
describe('additional lecturer permissions',()=>{
  const lecturer={id:'l',role:'SUPERVISOR'}
  test('material scope requires real assignment or existing plan supervision',()=>{
    expect(learningMaterialScope(lecturer)).toEqual({OR:[{supervisorId:'l'},{lecturers:{some:{lecturerId:'l',active:true}}}]})
    expect(learningMaterialScope({id:'s',role:'STUDENT'})).toEqual({programId:{in:[]}})
  })
  test('lecturer can register expected material only',()=>{
    expect(canReceiveAsLecturer(lecturer,true,'EXPECTED','receive')).toBe(true)
    expect(canReceiveAsLecturer(lecturer,false,'EXPECTED','receive')).toBe(false)
    for(const a of ['confirm','reopen','reschedule'])expect(canReceiveAsLecturer(lecturer,true,'EXPECTED',a)).toBe(false)
    expect(canReceiveAsLecturer(lecturer,true,'RECEIVED','receive')).toBe(false)
  })
})
