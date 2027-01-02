const ROOM_HTML = `<!doctype html>
<html lang="ar">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<title>قاعة المحاضرة | الأكاديمية</title>
<style>
  .academy-room { direction: rtl; box-sizing: border-box; margin: clamp(1rem,5dvh,2.5rem) auto; width: min(36rem,100%); padding: 1rem; font: 1rem/1.65 system-ui,sans-serif; color: #14213b; overflow-wrap:anywhere; }
  .academy-room h1 { font-size: 1.5rem; line-height: 1.4; margin: 0 0 .75rem; }
  .academy-room p { margin: 0 0 .75rem; }
  .academy-room-actions { display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; }
  .academy-room button,.academy-room a { display: inline-flex; align-items: center; min-height: 44px; box-sizing: border-box; padding: .4rem .65rem; }
  .academy-room button { border: 1px solid #14213b; border-radius: .4rem; background: #14213b; color: white; font: inherit; }
  .academy-room button:disabled { opacity: .65; }
  .academy-room a { color: #153b88; }
  .academy-room [hidden],.academy-room[hidden] { display: none !important; }
</style>
<script defer src="/lecture-room-client.js"></script>
</head>
<body>
<main id="academy-room" class="academy-room" dir="rtl">
  <h1>قاعة المحاضرة</h1>
  <p>اللقاء داخل الأكاديمية. تأكيد الحضور من صلاحية المشرف.</p>
  <p id="academy-room-status" role="status" aria-live="polite">اضغط للانضمام، ثم اتبع تعليمات الصوت والكاميرا داخل القاعة.</p>
  <div class="academy-room-actions">
    <button id="academy-room-join" type="button" disabled>انضم إلى القاعة</button>
    <button id="academy-room-reload" type="button" hidden>إعادة تحميل القاعة</button>
    <a id="academy-room-leave" href="/dashboard?tab=lectures">العودة إلى المحاضرات</a>
  </div>
  <noscript><p>تحتاج القاعة إلى JavaScript لتشغيل Zoom داخل الأكاديمية.</p></noscript>
</main>
</body>
</html>`

const headers = {
  'Cache-Control': 'private, no-store',
  'Content-Type': 'text/html; charset=utf-8',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
}

export async function GET(req: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) {
    return new Response(null, { status: 404, headers })
  }
  // This document is a generic shell. Access, issuance and attendance are
  // checked only by the existing authenticated POST after a deliberate tap.
  const campusPrograms = new URL(req.url).searchParams.getAll('campusProgram')
  const program = campusPrograms.length === 1 ? campusPrograms[0] : ''
  // Only a program identifier is accepted. The linked board checks the signed-in
  // student's own program again; this is navigation, never a grant of access.
  const html = /^[A-Za-z0-9_-]{1,128}$/.test(program)
    ? ROOM_HTML.replace('href="/dashboard?tab=lectures"', `href="/campus/lectures/${program}?view=meetings"`)
    : ROOM_HTML
  return new Response(html, { headers })
}
