import { db } from '@/lib/db'
import { cookies, headers } from 'next/headers'
import { randomBytes, createHash, createHmac, timingSafeEqual } from 'crypto'
export { hashPassword, verifyPassword } from '@/lib/password'

const SESSION_COOKIE = 'aact_session'
const SESSION_DAYS = 30

function hashSessionToken(token: string) {
  return createHash('sha256').update(String(token || '')).digest('hex')
}

export async function createSession(userId: string) {
  const account = await db.user.findUnique({ where: { id: userId }, select: { status: true } })
  if (account?.status !== 'ACTIVE') throw new Error('ACCOUNT_DISABLED')
  const token = randomBytes(32).toString('base64url')
  const tokenHash = hashSessionToken(token)
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000)
  await db.session.create({ data: { token: tokenHash, userId, expiresAt } })
  const store = await cookies()
  // A new login must not inherit a previous account's display-only status.
  store.delete(STATUS_COOKIE)
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  })
  return token
}

// قراءة رمز الجلسة من الترويسة أولاً (Authorization: Bearer) ثم من الكوكيز
// ترويسة Bearer ضرورية لأن بعض البيئات (iframe / حجب كوكيز الطرف الثالث / تطبيق أندرويد)
// تحجب كوكيز الجلسة، فنعتمد عليها كقناة أساسية والكوكيز كاحتياطي
async function getSessionToken(): Promise<string | null> {
  try {
    const h = await headers()
    const auth = h.get('authorization')
    if (auth?.toLowerCase().startsWith('bearer ')) {
      const t = auth.slice(7).trim()
      if (t) return t
    }
  } catch {
    // قد لا تكون ترويسات الطلب متاحة في بعض سياقات الخادم؛ نكمل للكوكيز كاحتياط.
  }
  try {
    const store = await cookies()
    return store.get(SESSION_COOKIE)?.value ?? null
  } catch {
    return null
  }
}

export async function destroySession() {
  const token = await getSessionToken()
  if (token) {
    // المخزّن في القاعدة هو هاش الرمز فقط؛ نبحث بالهاش دائماً حتى لا تصلح القيمة المخزّنة نفسها كرمز دخول.
    await db.session.deleteMany({ where: { token: hashSessionToken(token) } }).catch((error) => { console.warn('Failed to delete auth session during logout.', error) })
  }
  try {
    const store = await cookies()
    store.delete(SESSION_COOKIE)
    store.delete(STATUS_COOKIE)
  } catch {
    // قد يفشل حذف الكوكي خارج سياق استجابة صالح؛ حذف الجلسة من قاعدة البيانات يكفي كإبطال.
  }
}

const ACTIVITY_STAMP_INTERVAL_MS = 15 * 60 * 1000

// خدمة المتابعة: ختم آخر نشاط موثّق للمستخدم، مخنوقًا كل 15 دقيقة كحد أقصى.
// إضافي فقط ومعزول الفشل تمامًا: أي خطأ هنا لا يمنع المصادقة ولا يغيّر نتيجتها.
async function stampUserActivity(user: { id: string; lastActivityAt?: Date | null }) {
  try {
    const last = user.lastActivityAt ? new Date(user.lastActivityAt).getTime() : 0
    if (Date.now() - last < ACTIVITY_STAMP_INTERVAL_MS) return
    await db.user.update({ where: { id: user.id }, data: { lastActivityAt: new Date() } })
  } catch {
    // تجاهل: الختم لا يكسر تسجيل الدخول أبدًا
  }
}

async function readSession() {
  const token = await getSessionToken()
  if (!token) return null
  return db.session.findFirst({
    // كل الجلسات تُنشأ بهاش SHA-256 فقط (createSession)؛ مطابقة الهاش وحدها تكفي للرمز الخام الشرعي،
    // وقبول القيمة المخزّنة كما هي كان يجعل تسريب صف الجلسة مساوياً لتسريب الرمز نفسه.
    where: { token: hashSessionToken(token) },
    include: { user: true },
  })
}

const STATUS_COOKIE = 'aact_account_status'
function statusSecret() { return process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || '' }
// The session credential is revoked for a suspended account; this signed,
// display-only cookie lets status surfaces still say «حسابك موقوف»
// instead of treating the person as a visitor. It grants nothing.
async function rememberSuspended(userId: string) {
  const secret = statusSecret()
  if (!secret) return
  try {
    const payload = Buffer.from(JSON.stringify({ id: userId, exp: Date.now() + 7 * 24 * 60 * 60 * 1000 })).toString('base64url')
    const signature = createHmac('sha256', secret).update(payload).digest('base64url')
    const store = await cookies()
    store.set(STATUS_COOKIE, payload + '.' + signature, {
      httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/',
      maxAge: 7 * 24 * 60 * 60,
    })
  } catch { /* display only; revocation already happened */ }
}
async function suspendedFromCookie() {
  const secret = statusSecret()
  if (!secret) return null
  try {
    const store = await cookies()
    const raw = store.get(STATUS_COOKIE)?.value || ''
    const [payload, signature] = raw.split('.')
    if (!payload || !signature) return null
    const expected = createHmac('sha256', secret).update(payload).digest('base64url')
    if (signature.length !== expected.length ||
        !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString())
    if (!data?.id || typeof data.exp !== 'number' || data.exp < Date.now()) return null
    const user = await db.user.findUnique({ where: { id: String(data.id) } })
    return user && user.status !== 'ACTIVE' ? user : null
  } catch { return null }
}

export async function getCurrentUser({ propagateLookupFailure = false } = {}) {
  try {
    const session = await readSession()
    if (!session) return null
    if (session.expiresAt < new Date()) {
      await db.session.deleteMany({ where: { id: session.id } }).catch(() => {})
      return null
    }
    // Suspended: revoke the session credential on this request, and leave
    // only the signed display cookie so status surfaces can say
    // «حسابك موقوف» instead of «زائر».
    if (session.user.status !== 'ACTIVE') {
      await db.session.deleteMany({ where: { id: session.id } }).catch(() => {})
      await rememberSuspended(session.user.id)
      return null
    }
    await stampUserActivity(session.user)
    return session.user
  } catch (error) {
    // Revalidation callers must distinguish a storage outage from sign-out.
    if (propagateLookupFailure) throw error
    return null
  }
}

// Status display only: a suspended account must be told it is suspended,
// not silently treated as a visitor. This grants nothing — every caller
// must branch on status !== 'ACTIVE' before exposing any record, and
// getCurrentUser above remains the only authenticated identity.
export async function getSessionUserForStatus({ propagateLookupFailure = false } = {}) {
  try {
    const session = await readSession()
    if (!session || session.expiresAt < new Date()) return suspendedFromCookie()
    if (session.user.status === 'ACTIVE') {
      await stampUserActivity(session.user)
      return session.user
    }
    await db.session.deleteMany({ where: { id: session.id } }).catch(() => {})
    await rememberSuspended(session.user.id)
    return session.user
  } catch (error) {
    // Opt-in callers with a retry state must not treat an unavailable
    // authenticated-session lookup as a confirmed anonymous visit.
    if (propagateLookupFailure) throw error
    return null
  }
}

/** Read-only binding for private campus exam references. No cookie credential is returned. */
export async function getVerifiedStudentCampusSession() {
  const session = await readSession()
  if (!session || +session.expiresAt <= Date.now() || session.user.status !== 'ACTIVE' ||
      session.user.role !== 'STUDENT' || !session.user.emailVerifiedAt || !session.user.email.trim()) return null
  return { actorId: session.userId, sessionId: session.id }
}

export async function requireUser() {
  const user = await getCurrentUser()
  if (!user) throw new Error('UNAUTHORIZED')
  return user
}

export async function requireAdmin() {
  const user = await getCurrentUser()
  if (!user || user.role !== 'ADMIN') throw new Error('UNAUTHORIZED')
  return user
}
