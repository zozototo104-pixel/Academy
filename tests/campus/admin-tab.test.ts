import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const source = (file: string) => readFileSync(join(import.meta.dir, '../../src', file), 'utf8')

test('campus admin is its own top-level tab, not stacked inside books', () => {
  const admin = source('components/aact/AdminView.tsx')
  expect(admin).toContain("'books', 'campus'")
  expect(admin).toContain('<TabsTrigger value="campus"')
  expect(admin).toContain('المقر الافتراضي</TabsTrigger>')
  const books = admin.slice(admin.indexOf('<TabsContent value="books"'), admin.indexOf('<TabsContent value="campus"'))
  expect(books).toContain('<AdminBooksTab />')
  expect(books).not.toContain('<CampusAdmin />')
  const campus = admin.slice(admin.indexOf('<TabsContent value="campus"'), admin.indexOf('<TabsContent value="knowledge-ai-repair"'))
  expect(campus).toContain('<CampusAdmin />')
})

test('each campus admin item is an independent mobile screen, long lists folded', () => {
  const campus = source('components/campus/CampusAdmin.tsx')
  for (const label of ['المقر الآن','طلبات المراجعة','الموظفون والمكاتب','قاعة المذاكرة','المكتبة','الصوت الحي','الخريجون السابقون']) {
    expect(campus).toContain(label)
  }
  expect(campus).toContain('<ManageHub section="requests"/>')
  expect(campus).toContain('<ManageHub section="staff"/>')
  expect(campus).toContain('دعوة الخريجين السابقين')
  expect(campus).toContain('href="/campus/graduation"')
  expect(campus).toContain('grid-cols-2')
  expect(campus).toContain('min-h-11')
  expect(campus).toContain('الأسعار والاشتراكات')
  expect(campus).toContain('الإعلانات والأسئلة')
  expect(campus).toContain('<CampusGraduationInvites/>')
  expect(campus).toContain('عرض المزيد من هذه الصفحة')
  expect(campus).not.toContain('المقر · قاعة المذاكرة وإتاحة الكتب')
})

test('live campus board is number and room cards, empty rooms folded', () => {
  const presence = source('components/campus/CampusPresence.tsx')
  expect(presence).toContain('المقر الآن · آخر ٣٥ ثانية')
  for (const label of ['المتصلون','زوار','طلاب','الطاقم','الأرضي','الأول','الثاني','القاعات والمكاتب النشطة','القاعات الفارغة']) {
    expect(presence).toContain(label)
  }
  expect(presence).toContain('grid grid-cols-2 gap-2 sm:grid-cols-4')
  expect(presence).not.toContain('المتصلون {stats.users} ·')
  expect(presence).not.toContain('stats.places.map(p=><p')
})
