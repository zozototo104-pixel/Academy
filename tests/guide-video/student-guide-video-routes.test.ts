import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, expect as browserExpect, type Browser, type Page } from '@playwright/test'
import type { StudentGuideVideo } from '../../src/lib/student-guide-video-core'

// Source-level guards for the student guide video endpoints: the tab must
// never appear for the wrong student, and the video must never be managed
// outside the admin announcements gate. Same pattern as lecture-routes-guard.

const apiRoot = join(import.meta.dir, '../../src/app/api')
const componentsRoot = join(import.meta.dir, '../../src/components/aact')

function readFile(rel: string, root: string = apiRoot): string {
  return readFileSync(join(root, rel), 'utf8')
}

describe('student guide video route guards', () => {
  test('the student route requires an authenticated user', () => {
    const route = readFile('my/guide-video/route.ts')
    expect(route).toContain('requireUser()')
  })

  test('the student route checks an ACTIVE enrollment in the filmed HRM program server-side', () => {
    const route = readFile('my/guide-video/route.ts')
    expect(route).toContain('STUDENT_GUIDE_VIDEO_PROGRAM_ID')
    expect(route).toContain("status: 'ACTIVE'")
    expect(route).toContain('db.enrollment.findFirst')
  })

  test('the student route answers 404 when the student is not eligible or no active guide exists', () => {
    const route = readFile('my/guide-video/route.ts')
    expect(route).toContain('isStudentGuideVideoVisible')
    expect(route.match(/status: 404/g)?.length).toBeGreaterThanOrEqual(2)
  })

  test('selected-program guide HTTP route rejects other programs and expired study even with ACTIVE status', async () => {
    const { mock } = await import('bun:test')
    const { NextRequest } = await import('next/server')
    const { STUDENT_GUIDE_VIDEO_PROGRAM_ID } = await import('../../src/lib/student-guide-video-core')
    let reads = 0
    let age = 1
    let signedIn = true
    let guideActive = true
    mock.module('@/lib/auth', () => ({
      requireUser: async () => {
        if (!signedIn) throw new Error('UNAUTHORIZED')
        return { id: 'qa-guide-student', role: 'STUDENT' }
      },
    }))
    mock.module('@/lib/db', () => ({
      db: {
        enrollment: { findFirst: async ({ where }: any) => {
          reads++
          expect(where).toEqual({ userId: 'qa-guide-student', programId: STUDENT_GUIDE_VIDEO_PROGRAM_ID, status: 'ACTIVE' })
          return { id: 'qa-enrollment', status: 'ACTIVE', certificateNo: null, createdAt: new Date(Date.now() - age * 86400000), extensionDays: 0, renewedUntil: null, program: { category: 'DIPLOMA', maxStudyDays: 90 } }
        } },
        setting: { findUnique: async () => ({ value: JSON.stringify({ active: guideActive, introText: 'QA scoped guide', videoUrl: 'https://media.example.test/guide.mp4', updatedAt: '2026-11-29T10:00:00.000Z' }) }) },
      },
    }))
    const { GET } = await import('../../src/app/api/my/guide-video/route')
    const request = (programId: string) => GET(new NextRequest('http://localhost/api/my/guide-video?programId=' + encodeURIComponent(programId)))
    expect((await request('another-program')).status).toBe(404)
    expect(reads).toBe(0)
    const own = await request(STUDENT_GUIDE_VIDEO_PROGRAM_ID)
    expect(own.status).toBe(200)
    expect((await own.json()).guide.introText).toBe('QA scoped guide')
    age = 100
    expect((await request(STUDENT_GUIDE_VIDEO_PROGRAM_ID)).status).toBe(404)
    age = 1; guideActive = false
    expect((await request(STUDENT_GUIDE_VIDEO_PROGRAM_ID)).status).toBe(404)
    signedIn = false
    expect((await request(STUDENT_GUIDE_VIDEO_PROGRAM_ID)).status).toBe(401)
  })

  test('the student route never leaks storage keys', () => {
    const route = readFile('my/guide-video/route.ts')
    expect(route).not.toContain('storageKey')
    expect(route).toContain('guideVideoDescriptor')
  })

  test('the admin route is admin-only, validated, and audited', () => {
    const route = readFile('admin/guide-video/route.ts')
    expect(route).toContain('canManageSiteAnnouncements')
    expect(route).toContain('writeStudentGuideVideo')
    expect(route).toContain("audit(auth.user, 'SYSTEM_UPDATE', 'STUDENT_GUIDE_VIDEO'")
    expect(route).toContain('status: 401')
    expect(route).toContain('status: 403')
  })

  test('the shared media delete protects the saved guide video as well as saved announcements', () => {
    const route = readFile('admin/announcements/media/route.ts')
    expect(route).toContain('readStudentGuideVideo')
    expect(route).toContain('guide?.videoUrl?.includes(mediaPath)')
    expect(route).toContain('status: 409')
  })

  test('the admin section reuses the announcements media upload flow (INIT / direct PUT / COMPLETE)', () => {
    const section = readFile('AdminGuideVideoSection.tsx', componentsRoot)
    expect(section).toContain("'/api/admin/announcements/media'")
    expect(section).toContain("action: 'INIT'")
    expect(section).toContain("action: 'COMPLETE'")
    expect(section).toContain("'/api/admin/guide-video'")
    expect(section).toContain('DEFAULT_STUDENT_GUIDE_VIDEO_INTRO')
  })

  test('the student tab renders the intro and the LecturePlayer from the descriptor', () => {
    const tab = readFile('StudentGuideVideoTab.tsx', componentsRoot)
    expect(tab).toContain('guideVideoDescriptor')
    expect(tab).toContain('<LecturePlayer')
    expect(tab).toContain('introText')
  })
})

// Exercise the real editor, player, API helper, and UI components. Only HTTP
// responses are isolated; no database, cloud upload, or live account is used.
// `quality` installs Chromium in test:ai-ui-wiring before test:guide-video.
// Standalone: bunx playwright install chromium && bun run test:guide-video
const OLD_VIDEO = 'https://media.example.test/old.mp4'
const NEW_VIDEO = 'https://media.example.test/new.mp4'
const REPLACEMENT_VIDEO = 'https://media.example.test/replacement.mp4'
const UPLOAD_KEY = 'announcements/media/guide-editor-test.mp4'

function savedGuide(patch: Partial<StudentGuideVideo> = {}): StudentGuideVideo {
  return {
    active: true,
    introText: 'المقدمة المحفوظة',
    videoUrl: OLD_VIDEO,
    updatedAt: '2026-11-29T10:00:00.000Z',
    ...patch,
  }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

let directory: string | undefined
let browser: Browser | undefined
let server: ReturnType<typeof Bun.serve> | undefined

async function withPage(run: (page: Page) => Promise<void>) {
  if (!browser || !server) throw new Error('Guide editor browser fixture is not ready')
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('https://media.example.test/**', (route) => route.fulfill({
    status: 200,
    contentType: 'video/mp4',
    body: Buffer.alloc(0),
  }))
  try {
    await run(page)
    expect(errors).toEqual([])
  } finally {
    await page.close()
  }
}

async function openEditor(page: Page) {
  await page.goto(`http://127.0.0.1:${server!.port}/`)
}

function editorControls(page: Page) {
  return {
    url: page.locator('input[dir="ltr"]'),
    intro: page.locator('textarea'),
    active: page.getByRole('checkbox'),
    upload: page.locator('input[type="file"]'),
    remove: page.locator('button').filter({ has: page.locator('svg.lucide-x') }),
    save: page.getByRole('button', { name: 'حفظ فيديو الدليل', exact: true }),
  }
}

async function uploadVideo(page: Page) {
  await editorControls(page).upload.setInputFiles({
    name: 'guide-editor-test.mp4',
    mimeType: 'video/mp4',
    // The HTTP upload boundary is mocked. This test exercises editor state,
    // not decoding, object storage, or the media signature validator.
    buffer: Buffer.from('isolated editor upload fixture'),
  })
  await browserExpect(editorControls(page).url).toHaveValue(NEW_VIDEO)
}

describe('student guide video editor behavior', () => {
  beforeAll(async () => {
    const root = resolve(import.meta.dir, '../..')
    directory = mkdtempSync(join(root, '.guide-video-browser-'))
    const entry = join(directory, 'fixture.tsx')
    writeFileSync(entry, `
      import React from 'react'
      import { createRoot } from 'react-dom/client'
      import { AdminGuideVideoSection } from '../src/components/aact/AdminGuideVideoSection'
      createRoot(document.getElementById('root')).render(<AdminGuideVideoSection />)
    `)
    const bundle = await Bun.build({ entrypoints: [entry], target: 'browser', outdir: join(directory, 'dist') })
    if (!bundle.success) throw new Error(`Guide editor fixture build failed: ${bundle.logs.join('\n')}`)
    const output = bundle.outputs.find((item) => item.path.endsWith('.js'))
    if (!output) throw new Error('Guide editor fixture JavaScript was not built')
    const javascript = await output.text()
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname
        if (path === '/fixture.js') return new Response(javascript, { headers: { 'content-type': 'text/javascript' } })
        if (path !== '/') return new Response('Unexpected fixture request', { status: 404 })
        return new Response(
          '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
          { headers: { 'content-type': 'text/html' } },
        )
      },
    })
    browser = await chromium.launch({ headless: true })
  }, 60_000)

  afterAll(async () => {
    await browser?.close()
    server?.stop(true)
    if (directory) rmSync(directory, { recursive: true, force: true })
  })

  test('replacing a direct video changes the actual player source', async () => {
    await withPage(async (page) => {
      await page.route('**/api/admin/guide-video', (route) => route.fulfill({ json: { guide: savedGuide() } }))
      await openEditor(page)
      await browserExpect(page.locator('video')).toHaveJSProperty('src', OLD_VIDEO)
      await editorControls(page).url.fill(NEW_VIDEO)
      await browserExpect(page.locator('video')).toHaveJSProperty('src', NEW_VIDEO)
    })
  }, 20_000)

  test('a failed initial read cannot be saved as empty settings, and retry restores the saved guide', async () => {
    await withPage(async (page) => {
      let reads = 0
      let writes = 0
      await page.route('**/api/admin/guide-video', async (route) => {
        if (route.request().method() === 'PUT') {
          writes++
          await route.fulfill({ json: { guide: savedGuide() } })
          return
        }
        reads++
        await route.fulfill(reads === 1
          ? { status: 500, json: { error: 'تعذر قراءة إعدادات الدليل' } }
          : { json: { guide: savedGuide() } })
      })
      await openEditor(page)
      const retry = page.getByRole('button', { name: /إعادة المحاولة/ })
      await browserExpect(retry).toBeVisible()
      const save = editorControls(page).save
      if (await save.count()) {
        await browserExpect(save).toBeDisabled()
        await save.evaluate((button) => (button as HTMLButtonElement).click())
      }
      expect(writes).toBe(0)
      await retry.click()
      await browserExpect(editorControls(page).url).toHaveValue(OLD_VIDEO)
      await browserExpect(editorControls(page).active).toBeChecked()
      await browserExpect(editorControls(page).intro).toHaveValue('المقدمة المحفوظة')
      await browserExpect(save).toBeEnabled()
      expect(reads).toBe(2)
      expect(writes).toBe(0)
    })
  }, 20_000)

  test('pending saves lock every media mutation and cannot delete the video being saved', async () => {
    await withPage(async (page) => {
      const saving = deferred()
      const releaseSave = deferred()
      let deletes = 0
      await page.route('**/api/admin/guide-video', async (route) => {
        if (route.request().method() === 'PUT') {
          saving.resolve()
          await releaseSave.promise
          await route.fulfill({ json: { guide: savedGuide({ videoUrl: NEW_VIDEO }) } })
        } else {
          await route.fulfill({ json: { guide: savedGuide() } })
        }
      })
      await page.route('**/api/admin/announcements/media**', async (route) => {
        if (route.request().method() === 'DELETE') {
          deletes++
          await route.fulfill({ json: { ok: true } })
        } else {
          await route.fulfill({ json: { url: NEW_VIDEO, key: UPLOAD_KEY, mimeType: 'video/mp4' } })
        }
      })
      try {
        await openEditor(page)
        await browserExpect(editorControls(page).url).toHaveValue(OLD_VIDEO)
        await uploadVideo(page)
        const controls = editorControls(page)
        await controls.save.click()
        await saving.promise
        for (const control of Object.values(controls)) await browserExpect(control).toBeDisabled()
        // Native click respects a disabled button, so this also checks that
        // no cleanup request escapes while the request remains unresolved.
        await controls.remove.evaluate((button) => (button as HTMLButtonElement).click())
        expect(deletes).toBe(0)
        releaseSave.resolve()
        await browserExpect(controls.save).toBeEnabled()
        await browserExpect(controls.url).toHaveValue(NEW_VIDEO)
        expect(deletes).toBe(0)
      } finally {
        releaseSave.resolve()
      }
    })
  }, 20_000)

  test('a successful save uses the returned guide without a second read that can erase it', async () => {
    await withPage(async (page) => {
      let reads = 0
      let writes = 0
      await page.route('**/api/admin/guide-video', async (route) => {
        if (route.request().method() === 'PUT') {
          writes++
          const payload = route.request().postDataJSON()
          await route.fulfill({ json: { guide: savedGuide({ ...payload, introText: payload.introText.trim() }) } })
          return
        }
        reads++
        await route.fulfill(reads === 1
          ? { json: { guide: savedGuide() } }
          : { status: 500, json: { error: 'تعذر إعادة القراءة بعد الحفظ' } })
      })
      await openEditor(page)
      const controls = editorControls(page)
      await browserExpect(controls.url).toHaveValue(OLD_VIDEO)
      await controls.intro.fill('  المقدمة الجديدة  ')
      await controls.save.click()
      await browserExpect(controls.intro).toHaveValue('المقدمة الجديدة')
      await browserExpect(controls.save).toBeEnabled()
      await browserExpect(controls.url).toHaveValue(OLD_VIDEO)
      await browserExpect(controls.active).toBeChecked()
      expect(reads).toBe(1)
      expect(writes).toBe(1)
    })
  }, 20_000)

  test('an abandoned upload is cleaned only after the replacement has been saved', async () => {
    await withPage(async (page) => {
      const saving = deferred()
      const releaseSave = deferred()
      const events: string[] = []
      await page.route('**/api/admin/guide-video', async (route) => {
        if (route.request().method() === 'PUT') {
          events.push('save-start')
          saving.resolve()
          await releaseSave.promise
          events.push('save-success')
          await route.fulfill({ json: { guide: savedGuide({ videoUrl: REPLACEMENT_VIDEO }) } })
        } else {
          await route.fulfill({ json: { guide: savedGuide() } })
        }
      })
      await page.route('**/api/admin/announcements/media**', async (route) => {
        if (route.request().method() === 'DELETE') {
          const key = new URL(route.request().url()).searchParams.get('key')
          events.push(`delete:${key}`)
          await route.fulfill({ json: { ok: true } })
        } else {
          await route.fulfill({ json: { url: NEW_VIDEO, key: UPLOAD_KEY, mimeType: 'video/mp4' } })
        }
      })
      try {
        await openEditor(page)
        await browserExpect(editorControls(page).url).toHaveValue(OLD_VIDEO)
        await uploadVideo(page)
        const controls = editorControls(page)
        await controls.remove.click()
        await browserExpect(controls.url).toHaveValue('')
        await controls.url.fill(REPLACEMENT_VIDEO)
        expect(events).toEqual([])
        await controls.save.click()
        await saving.promise
        expect(events).toEqual(['save-start'])
        releaseSave.resolve()
        await browserExpect(controls.save).toBeEnabled()
        expect(events).toEqual(['save-start', 'save-success', `delete:${UPLOAD_KEY}`])
        await browserExpect(controls.url).toHaveValue(REPLACEMENT_VIDEO)
        await browserExpect(page.locator('video')).toHaveJSProperty('src', REPLACEMENT_VIDEO)
      } finally {
        releaseSave.resolve()
      }
    })
  }, 20_000)

  test('an upload submitted in a failed network request is protected from later cleanup', async () => {
    await withPage(async (page) => {
      let failSave = true
      let failedAttempts = 0
      let successfulSaves = 0
      let deletes = 0
      await page.route('**/api/admin/guide-video', async (route) => {
        if (route.request().method() !== 'PUT') {
          await route.fulfill({ json: { guide: savedGuide() } })
        } else if (failSave) {
          // The server may have committed before the connection disappeared.
          // Keep aborting the API helper's retries so the editor sees failure.
          failedAttempts++
          await route.abort('connectionfailed')
        } else {
          successfulSaves++
          await route.fulfill({ json: { guide: savedGuide({ videoUrl: REPLACEMENT_VIDEO }) } })
        }
      })
      await page.route('**/api/admin/announcements/media**', async (route) => {
        if (route.request().method() === 'DELETE') {
          deletes++
          await route.fulfill({ json: { ok: true } })
        } else {
          await route.fulfill({ json: { url: NEW_VIDEO, key: UPLOAD_KEY, mimeType: 'video/mp4' } })
        }
      })
      await openEditor(page)
      await browserExpect(editorControls(page).url).toHaveValue(OLD_VIDEO)
      await uploadVideo(page)
      const controls = editorControls(page)
      await controls.url.fill(`${NEW_VIDEO}?download=1#t=30`)
      await controls.save.click()
      await browserExpect.poll(() => failedAttempts).toBeGreaterThan(0)
      await browserExpect(controls.save).toBeEnabled()
      await browserExpect(controls.url).toHaveValue(`${NEW_VIDEO}?download=1#t=30`)
      expect(deletes).toBe(0)
      failSave = false
      await controls.url.fill(REPLACEMENT_VIDEO)
      await controls.save.click()
      await browserExpect.poll(() => successfulSaves).toBe(1)
      await browserExpect(controls.save).toBeEnabled()
      await browserExpect(controls.url).toHaveValue(REPLACEMENT_VIDEO)
      expect(deletes).toBe(0)
    })
  }, 20_000)
})
