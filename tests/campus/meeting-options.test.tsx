import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { Participation } from '../../src/components/campus/CampusJoin'

const render = (join:string) => renderToStaticMarkup(
  <Participation id="qa-session" join={join} connected={()=>{}}/>,
)

test('an external meeting starts with an explanation and in-room support',()=>{
  const html=render('external')
  expect(html).toContain('طلب مساعدة داخل المقر')
  expect(html).toContain('اعتماد الحضور بيد المحاضر')
  expect(html).toMatch(/<details><summary[^>]*>خيارات الانضمام خارج المقر<\/summary><button/)
  expect(html).not.toContain('<iframe')
  expect(html).not.toContain('href="https:')
})

test('embedded Zoom still starts from the room without an external launch prompt',()=>{
  const html=render('embedded')
  expect(html).toContain('بدء المشاركة عبر Zoom')
  expect(html).not.toContain('خيارات الانضمام خارج المقر')
  expect(html).not.toContain('<iframe')
})
