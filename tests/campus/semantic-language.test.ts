import { expect, test } from 'bun:test'
import { projectCampusLanguage } from '../../src/lib/campus-semantic-language'

test('closed vocabulary preserves operator, record, and reference order, not canned answers', () => {
  const a=projectCampusLanguage('متى تنطلق دفعتي؟')
  const b=projectCampusLanguage('متى اسدد دفعتي؟')
  expect(a.parts[0].symbols[0]).toBe('WHEN')
  expect(a.parts[0].symbols).not.toEqual(b.parts[0].symbols)
  expect(a.parts[0].symbols).toContain('BATCH_OR_PAYMENT')
  expect(a.parts[0].symbols).toContain('POSSESSIVE_SELF')
  expect(projectCampusLanguage('مش الفاتورة، كيف أسجل؟').parts.map(x=>x.symbols[0])).toEqual(['NOT','HOW'])
})
test('arbitrary private prose, identifiers and values are never copied; sibling clauses survive', () => {
  const privateName='سالم غريب'
  const result=projectCampusLanguage('متى دفعتي؟، اسم '+privateName+' ورقم 123456789، كيف أسجل؟',[privateName])
  const payload=JSON.stringify(result)
  expect(payload).not.toContain(privateName)
  expect(payload).not.toContain('123456789')
  expect(result.parts[1]).toEqual({symbols:['PROTECTED'],incomplete:true})
  expect(result.parts[2].symbols).toContain('HOW')
  const unknown=projectCampusLanguage('كيف دحروج النعرة البهيشية؟')
  expect(unknown.parts[0].incomplete).toBeTrue()
  expect(JSON.stringify(unknown)).not.toContain('النعرة')
})

test('grammatical subject and relative markers do not conflate a student with another person',()=>{
 const self=projectCampusLanguage('أنا طالب، مين المشرف المعيّن إلي؟')
 expect(self.parts[0].symbols).toContain('FIRST_PERSON')
 expect(self.parts[0].symbols).toContain('STUDENT_ROLE')
 expect(self.parts[0].symbols).not.toContain('OTHER_PERSON')
 expect(self.parts[1].symbols).toContain('MINE')
 const relative=projectCampusLanguage('المكتب اللي بيرشد الطلاب')
 expect(relative.parts[0].symbols).toContain('RELATIVE')
 expect(relative.parts[0].symbols).not.toContain('MINE')
 expect(projectCampusLanguage('طالب آخر').parts[0].symbols).toContain('OTHER_PERSON')
})
