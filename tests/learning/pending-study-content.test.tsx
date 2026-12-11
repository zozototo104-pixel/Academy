import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { PendingStudyContent } from '@/components/aact/PendingStudyContent'

test('pending curriculum only offers scoped book downloads in progressive programs', () => {
  const books = [{ id: 'qa/book', title: 'QA released' }]
  const render = (progressive: boolean, rows = books) => renderToStaticMarkup(
    <PendingStudyContent progressive={progressive} books={rows} message="QA pending" />
  )
  const released = render(true)
  expect(released).toContain('href="/api/books/qa%2Fbook/download"')
  expect(released).toContain('QA released')
  expect(released).toContain('QA pending')
  expect(render(false)).not.toContain('QA released')
  expect(render(true, [])).not.toContain('href=')
})
