import {expect,test} from 'bun:test'
import {exactSupervisorTarget} from '../../src/lib/supervisor-service-target'
const a={studentId:'synthetic-owner',programId:'programme-alpha',admissionId:'entry-alpha',fullName:'اسم تجريبي واحد',programTitle:'تخصص ألف',reference:'AACT-2026-5555'}
const b={...a,programId:'programme-beta',admissionId:'entry-beta',programTitle:'تخصص باء',reference:'AACT-2026-9000'}
test('explicit different-program admission reference prevents same-name fallback',()=>{
 expect(exactSupervisorTarget('افتح سجل اسم تجريبي واحد، AACT-2026-9000',[a],a.programId)).toBeNull()
 expect(exactSupervisorTarget('افتح سجل اسم تجريبي واحد، AACT-2026-9000',[a,b],a.programId)).toBeNull()
})
test('multiple explicit references never select a target',()=>{
 expect(exactSupervisorTarget('AACT-2026-5555 و AACT-2026-9000',[a],a.programId)).toBeNull()
})
test('same exact reference resolves in scope and names remain scoped',()=>{
 expect(exactSupervisorTarget('مراجعة aact-2026-5555',[a,b],a.programId)).toEqual(a)
 expect(exactSupervisorTarget('اسم تجريبي واحد',[a,b],a.programId)).toEqual(a)
 expect(exactSupervisorTarget('اسم تجريبي واحد',[a,b])).toBeNull()
})
