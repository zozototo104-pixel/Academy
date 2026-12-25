/// <reference types="bun-types" />
import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { AdminAiCostPolicy } from '../../src/components/aact/AdminAiCostPolicy'

test('the cost editor initially offers only an explicit read, without spending or settings mutation', () => {
  const rendered = renderToStaticMarkup(createElement(AdminAiCostPolicy))
  expect(rendered).toContain('عرض وتعديل السياسة')
  expect(rendered).not.toContain('أؤكد حفظ الأذونات')
  const source = readFileSync('src/components/aact/AdminAiCostPolicy.tsx', 'utf8')
  expect(source).not.toContain('useEffect(')
  expect(source).toContain("action: 'text-ai-cost-policy-read'")
  expect(source).toContain('onClick={() => setConfirm(true)}')
  expect(source).toContain('onClick={save}>أؤكد حفظ الأذونات')
  expect(source).toContain("action: 'text-ai-cost-policy-save', revision: snapshot.revision, confirmed: true, policy")
  expect(source).toContain("daily: '0', monthly: '0'")
  expect(source).toContain('تفعيل السياسة الصريحة قد يستبعد')
})
