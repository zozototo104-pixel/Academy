import {expect,test} from 'bun:test'
import {directorCaseKindLabel} from '../../src/lib/campus-director-case-label'
test('a supervisor proposal does not appear as an exam reopening or an installment',()=>{
  expect(directorCaseKindLabel('UNIT_PROPOSAL_REJECTED')).toBe('مراجعة رفض مقترح المنهج المشترك')
  expect(directorCaseKindLabel('REOPEN_REJECTED')).toBe('مراجعة رفض إعادة الفتح')
  expect(directorCaseKindLabel('INSTALLMENT_REJECTED')).toBe('مراجعة رفض التقسيط')
  expect(directorCaseKindLabel('UNSUPPORTED')).toBe('نوع القضية غير متاح')
})
