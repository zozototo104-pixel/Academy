import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ReadingDesk } from '../../src/components/campus/StudyBook'

const read = (path: string) => readFileSync(path, 'utf8')

describe('Stage 1 — Live Open Book & Natural Study Seat inside Campus', () => {
  test('ReadingDesk detects absent WebGL upfront and renders an explicit Arabic study-desk fallback', () => {
    const html = renderToStaticMarkup(createElement(ReadingDesk, { reading: true, turn: 0 }))
    // In SSR / no-WebGL environments (typeof WebGL2RenderingContext === "undefined"),
    // ReadingDesk must not silently render a broken canvas without fallback status.
    expect(html).not.toContain('<canvas')
    expect(html).toContain('العرض الخفيف')
    expect(html).toContain('مكتب القراءة')
    expect(html).toContain('لا يسجّل حضورًا أو إكمالًا رسميًا')
  })

  test('StudyBook delegates foreground reading to independent StudyBookSpread with TOC, two-page spread, zoom, and strict official completion', () => {
    const bookSrc = read('src/components/campus/StudyBook.tsx')
    expect(bookSrc).toContain('StudyBookSpread')
    expect(bookSrc).toContain('StudySeatStage')

    const spreadSrc = read('src/components/campus/StudyBookSpread.tsx')
    expect(spreadSrc).toContain('data-campus-open-book="true"')
    expect(spreadSrc).toContain('فهرس أقسام الوحدة')
    expect(spreadSrc).toContain('تسجيل إكمال الوحدة')
    // Switching pages or closing must never fabricate official completion.
    expect(spreadSrc).not.toContain('/api/progress')
    // Official StudySave bookmarkSlot must mount once only to avoid competing revision PUTs.
    expect(spreadSrc.match(/\{bookmarkSlot\}/g)?.length ?? 0).toBe(1)
  })
})
