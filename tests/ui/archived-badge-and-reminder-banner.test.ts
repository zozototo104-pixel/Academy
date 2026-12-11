import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const read = (rel: string) => readFileSync(join(root, rel), 'utf8')

describe('archived question badge and mobile reminder banner layout guards', () => {
  test('AdminBooks and AdminQualityTab render distinct «مؤرشف» badge for ARCHIVED questions', () => {
    const books = read('src/components/aact/AdminBooks.tsx')
    const quality = read('src/components/aact/AdminQualityTab.tsx')

    expect(books).toContain("q.status === 'ARCHIVED' ? 'مؤرشف' : 'بانتظار المراجعة'")
    expect(quality).toContain("question.status === 'ARCHIVED' ? 'مؤرشف' : 'بانتظار المراجعة'")
  })

  test('StudentReminderBanner stacks cleanly on narrow mobile viewports without squeezing content or overflowing inputs', () => {
    const banner = read('src/components/aact/StudentReminderBanner.tsx')

    expect(banner).toContain('basis-[calc(100%-1.75rem)] sm:basis-0')
    expect(banner).toContain('w-full shrink-0 rounded-2xl border-red-300 bg-white px-3 text-xs font-black text-red-700 hover:bg-red-100 sm:w-auto')
    expect(banner).toContain('min-w-[min(220px,100%)]')
    expect(banner).toContain('max-w-full whitespace-normal')
  })
})
