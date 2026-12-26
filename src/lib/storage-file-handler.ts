import { NextRequest, NextResponse } from 'next/server'
import { requireUser } from '@/lib/auth'
import { createSignedStorageUrlForKey, readStoredFile, signLocalStorageDownloadPath, verifyLocalStorageDownloadSignature } from '@/lib/storage'
import { isPrivateStorageKey, normalizeStorageKeyForPolicy } from '@/lib/prod-safety'
import { canAccessStorageKey } from '@/lib/file-access-policy'

const SIGNED_URL_TTL_SECONDS = 5 * 60
const ANNOUNCEMENT_MEDIA_TTL_SECONDS = 60 * 60

type RouteContext = { params: { key?: string[] } | Promise<{ key?: string[] }> }
type FileRouteUser = Awaited<ReturnType<typeof requireUser>>
type FileRouteDeps = {
  requireUser: () => Promise<FileRouteUser>
  canAccessStorageKey: (key: string, user: FileRouteUser) => Promise<boolean>
  readStoredFile: typeof readStoredFile
  createSignedStorageUrlForKey: typeof createSignedStorageUrlForKey
  signLocalStorageDownloadPath: typeof signLocalStorageDownloadPath
  verifyLocalStorageDownloadSignature: typeof verifyLocalStorageDownloadSignature
  now: () => number
}

const productionDeps: FileRouteDeps = {
  requireUser,
  canAccessStorageKey,
  readStoredFile,
  createSignedStorageUrlForKey,
  signLocalStorageDownloadPath,
  verifyLocalStorageDownloadSignature,
  now: () => Date.now(),
}

async function handleFileGet(req: NextRequest, context: RouteContext, deps: FileRouteDeps) {
  const params = await context.params
  const key = normalizeStorageKeyForPolicy((params.key || []).join('/'))
  if (!key) return NextResponse.json({ error: 'مفتاح الملف مطلوب' }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
  // Only the live supervision assignment may authorize an attachment.
  if (key.toLowerCase().startsWith('supervision-private/')) return new NextResponse(null, {status:404})
  // Both managed and historical recordings have their own authorization
  // endpoints. Generic signed redirects must not outlive a scope change or
  // bypass the managed archive's integrity check.
  if (key.toLowerCase().startsWith('defense-recordings/')) {
    return NextResponse.json({ error: 'استخدم مسار التسجيل المحمي للمناقشة' }, { status: 403, headers: { 'Cache-Control': 'no-store' } })
  }

  const search = req.nextUrl.searchParams
  // Even old local signed links must pass the book-specific entitlement
  // check. Do not issue a transferable storage signature for course files.
  if (key.toLowerCase().startsWith('books/')) {
    try { await deps.requireUser() } catch {
      return NextResponse.json({ error: 'تسجيل الدخول مطلوب للوصول إلى الكتاب' }, { status: 401, headers: { 'Cache-Control': 'no-store' } })
    }
    const { db } = await import('@/lib/db')
    const historicalPaths = [...new Set(['/uploads/'+key, '/uploads/'+key.split('/').map(encodeURIComponent).join('/')])]
    const book = await db.book.findFirst({ where: { OR: [
      { storageKey: key },
      { storageKey: null, fileUrl: { in: historicalPaths } },
      { storageKey: null, fileUrl: null, link: { in: historicalPaths } },
    ] }, select: { id: true } })
    if (!book) return NextResponse.json({ error: 'الكتاب غير موجود' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
    // Use the actual download handler, not a public or signed redirect.
    // Even a valid historic signature or a JSON request never grants access.
    const { GET } = await import('@/app/api/books/[id]/download/route')
    const response = await GET(req, { params: Promise.resolve({ id: book.id }) })
    response.headers.set('Cache-Control', 'private, no-store, max-age=0')
    return response
  }
  if (search.get('download') === '1') {
    if (!deps.verifyLocalStorageDownloadSignature(key, search.get('expires'), search.get('signature'))) {
      return NextResponse.json({ error: 'رابط الملف منتهي أو غير صالح' }, { status: 403, headers: { 'Cache-Control': 'no-store' } })
    }
    const stored = await deps.readStoredFile({ provider: 'local', key })
    if (!stored) return NextResponse.json({ error: 'الملف غير موجود' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
    return new NextResponse(new Uint8Array(stored.buffer), {
      status: 200,
      headers: {
        'Content-Type': stored.mimeType || 'application/octet-stream',
        'Cache-Control': 'private, max-age=0, no-store',
        'Content-Disposition': key.startsWith('announcements/media/') ? 'inline' : `attachment; filename="${encodeURIComponent(key.split('/').pop() || 'file')}"`,
      },
    })
  }

  // Public announcement media is deliberately isolated by key prefix. The R2
  // bucket itself stays PRIVATE; each visitor receives a one-hour S3 GET
  // redirect. Never allow this bypass for student, certificate or agent files.
  if (/^announcements\/media\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}-.+\.(?:mp4|mov|webm|jpe?g|png|webp)$/i.test(key) && !isPrivateStorageKey(key)) {
    const url = deps.createSignedStorageUrlForKey(key, ANNOUNCEMENT_MEDIA_TTL_SECONDS)
    if (!url) return NextResponse.json({ error: 'ملف الإعلان غير متاح' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
    const redirect = NextResponse.redirect(new URL(url, req.url), 302)
    redirect.headers.set('Cache-Control', 'no-store')
    return redirect
  }

  let user: FileRouteUser
  try {
    user = await deps.requireUser()
  } catch {
    return NextResponse.json({ error: 'تسجيل الدخول مطلوب للوصول إلى الملف' }, { status: 401, headers: { 'Cache-Control': 'no-store' } })
  }

  if (!isPrivateStorageKey(key) && user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'هذا المسار مخصص للملفات الخاصة فقط' }, { status: 403, headers: { 'Cache-Control': 'no-store' } })
  }

  const allowed = await deps.canAccessStorageKey(key, user)
  if (!allowed) return NextResponse.json({ error: 'غير مصرح لك بالوصول إلى هذا الملف' }, { status: 403, headers: { 'Cache-Control': 'no-store' } })

  const legacyLocal = await deps.readStoredFile({ provider: 'local', key })
  const signedUrl = legacyLocal
    ? deps.signLocalStorageDownloadPath(key, deps.now() + SIGNED_URL_TTL_SECONDS * 1000)
    : deps.createSignedStorageUrlForKey(key, SIGNED_URL_TTL_SECONDS)
  if (!signedUrl) return NextResponse.json({ error: 'تعذر إنشاء رابط تحميل آمن' }, { status: 500, headers: { 'Cache-Control': 'no-store' } })

  const expiresAt = new Date(deps.now() + SIGNED_URL_TTL_SECONDS * 1000).toISOString()
  const wantsJson = search.get('format') === 'json' || (req.headers.get('accept') || '').includes('application/json')
  if (wantsJson) {
    return NextResponse.json({ ok: true, url: signedUrl, expiresAt }, { headers: { 'Cache-Control': 'no-store' } })
  }
  const redirect = NextResponse.redirect(new URL(signedUrl, req.url), 302)
  redirect.headers.set('Cache-Control', 'no-store')
  return redirect
}

export async function handleStorageFileGet(req: NextRequest, context: RouteContext, deps: Partial<FileRouteDeps> = {}) {
  return handleFileGet(req, context, { ...productionDeps, ...deps })
}
