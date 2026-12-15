/// <reference types="bun-types" />
import assert from 'node:assert/strict'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'

// No Academy login or real document. Mount the actual dialog without a
// Next server; only its image wrapper and the attachment HTTP response are fixtures.
const imageStub = {
  name: 'attachment-fixture-image',
  setup(build: import('bun').PluginBuilder) {
    build.onResolve({ filter: /^next\/image$/ }, () => ({ path: 'next/image', namespace: 'image-fixture' }))
    build.onLoad({ filter: /.*/, namespace: 'image-fixture' }, () => ({
      contents: "import React from 'react'; export default function Image({unoptimized, ...p}){ return React.createElement('img', p); }",
      loader: 'js',
    }))
  },
}
const fixture = path.join(import.meta.dir, 'test-agent-document-preview.fixture.tsx')
const built = await Bun.build({ entrypoints: [fixture], target: 'browser', plugins: [imageStub] })
assert.ok(built.success, built.logs.map(String).join('\n'))
const script = await built.outputs[0].text()
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const { pathname } = new URL(req.url)
    if (pathname === '/test.js') return new Response(script, { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } })
    return new Response('<!doctype html><html lang="ar"><meta charset="utf-8"><div id="root"></div><script src="/test.js" type="module"></script></html>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  },
})
const browser = await chromium.launch({ executablePath: process.env.AACT_CHROMIUM_EXECUTABLE || undefined })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  page.on('pageerror', (error) => console.error(error))
  let hits = 0
  await page.route('**/api/agent-docs/synthetic-doc', async (route) => {
    hits++
    if (hits === 1) return route.abort('connectionclosed')
    return route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'image/png', 'X-Document-Bytes': String(png.length) },
      body: hits === 2 ? png.subarray(0, 12) : png,
    })
  })
  await page.goto(`http://127.0.0.1:${server.port}`)
  await page.getByRole('button', { name: 'فتح المستند التجريبي' }).click()
  await expect(page.getByRole('alert')).toContainText('انقطع الاتصال')
  await expect(page.getByRole('img')).toHaveCount(0)
  await page.getByRole('button', { name: 'إعادة المحاولة' }).click()
  await expect(page.getByRole('alert')).toContainText('قبل اكتماله')
  await expect(page.getByRole('img')).toHaveCount(0)
  await page.getByRole('button', { name: 'إعادة المحاولة' }).click()
  const picture = page.getByRole('img', { name: 'صورة تجريبية.png' })
  await expect(picture).toBeVisible()
  await expect.poll(() => picture.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0)
  await expect(page.getByRole('link', { name: 'تنزيل المرفق' })).toHaveAttribute('download', 'صورة تجريبية.png')
  const downloadEvent = page.waitForEvent('download')
  await page.getByRole('link', { name: 'تنزيل المرفق' }).click()
  const download = await downloadEvent
  assert.equal(download.suggestedFilename(), 'صورة تجريبية.png')
  assert.equal(Buffer.from(await Bun.file(await download.path()).arrayBuffer()).equals(png), true)
  assert.equal(page.context().pages().length, 1)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  assert.equal(hits, 3)
  console.log('Attachment dialog: mobile viewport, network failure, incomplete bytes, retry, image, download, and no new tab passed.')
} finally {
  await browser.close()
  server.stop(true)
}
