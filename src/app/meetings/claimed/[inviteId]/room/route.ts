const headers = {
  'Cache-Control': 'private, no-store',
  'Content-Type': 'text/html; charset=utf-8',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
}

function roomHtml(returnPath: string) {
  return `<!doctype html>
<html lang="ar">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<title>اجتماع داخل الأكاديمية | AACT</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #0b1c30; font-family: system-ui, sans-serif; }
  .academy-meeting-room {
    direction: rtl; margin: clamp(1rem,5dvh,2.5rem) auto; width: min(36rem,calc(100% - 2rem));
    padding: 1.25rem; border-radius: 1rem; background: white; color: #14213b;
    font-size: 1rem; line-height: 1.65; overflow-wrap: anywhere;
  }
  .academy-meeting-room h1 { font-size: 1.5rem; line-height: 1.4; margin: 0 0 .75rem; }
  .academy-meeting-room p { margin: 0 0 .75rem; }
  .academy-meeting-actions { display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; }
  .academy-meeting-room button,.academy-meeting-room a {
    display: inline-flex; align-items: center; justify-content: center; min-height: 48px;
    padding: .55rem .9rem; font: inherit; font-weight: 700;
  }
  .academy-meeting-room button {
    border: 1px solid #14213b; border-radius: .6rem; background: #14213b; color: white;
  }
  .academy-meeting-room button:disabled { opacity: .65; }
  .academy-meeting-room a { color: #153b88; }
  .academy-meeting-room [hidden],.academy-meeting-room[hidden] { display: none !important; }
  .academy-meeting-room.is-audio-pending {
    position: fixed; z-index: 2147483647; top: max(.5rem,env(safe-area-inset-top));
    right: .5rem; left: .5rem; width: auto; max-width: 36rem; margin: 0 auto;
    padding: .65rem .8rem; border: 1px solid #b45309; background: #fffbeb;
    color: #451a03; box-shadow: 0 8px 30px rgba(0,0,0,.35); pointer-events: none;
  }
  .academy-meeting-room.is-audio-pending h1,
  .academy-meeting-room.is-audio-pending .academy-meeting-intro { display: none; }
  .academy-meeting-room.is-audio-pending p { margin: 0; font-weight: 700; }
  .academy-meeting-room.is-audio-pending a { min-height: 36px; pointer-events: auto; }
</style>
<script defer src="/meeting-room-client.js"></script>
</head>
<body>
<main id="academy-meeting-room" class="academy-meeting-room" dir="rtl">
  <h1>اجتماع داخل الأكاديمية</h1>
  <p class="academy-meeting-intro">ستبقى داخل متصفح الأكاديمية، ولا تحتاج إلى حساب أو تطبيق Zoom. الكاميرا والميكروفون اختياريان؛ يمكنك الدخول مستمعًا ثم تفعيل ما تريد من تحكم Zoom داخل الاجتماع.</p>
  <p id="academy-meeting-status" role="status" aria-live="polite">اضغط الزر للدخول. لن نطلب إذن الكاميرا أو الميكروفون قبل الدخول، ورفض أيٍّ منهما لا يمنع حضورك.</p>
  <div class="academy-meeting-actions">
    <button id="academy-meeting-join" type="button" disabled>دخول الاجتماع الآن</button>
    <button id="academy-meeting-reload" type="button" hidden>إعادة تحميل القاعة</button>
    <a id="academy-meeting-leave" href="${returnPath}">العودة إلى الدعوة</a>
  </div>
  <noscript><p>تحتاج القاعة إلى JavaScript لتشغيل الاجتماع داخل الأكاديمية.</p></noscript>
</main>
</body>
</html>`
}

export async function GET(req: Request, { params }: { params: Promise<{ inviteId: string }> }) {
  const { inviteId } = await params
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(inviteId)) {
    return new Response(null, { status: 404, headers })
  }
  // Generic shell only. The claimed-invite API rechecks the signed-in owner,
  // claim, meeting status and join window when the guest taps join.
  const presentations = new URL(req.url).searchParams.getAll('presentation')
  const campus = presentations.length === 1 && presentations[0] === 'campus'
  const returnPath = campus
    ? `/campus/meeting/claimed/${inviteId}`
    : `/meetings/claimed/${inviteId}`
  return new Response(roomHtml(returnPath), { headers })
}
