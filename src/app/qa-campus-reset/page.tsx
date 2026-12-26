'use client'

import { FormEvent, useEffect, useState } from 'react'

type Status = { ready: boolean; alreadyUsed: boolean; accounts: number }

export default function QaCampusResetPage() {
  const [status, setStatus] = useState<Status | null>(null)
  const [authorizationCode, setAuthorizationCode] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [message, setMessage] = useState('جارٍ التحقق من بيئة QA…')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    fetch('/api/qa-campus-reset', { cache: 'no-store' })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(data.error || 'المسار غير متاح')
        setStatus(data)
        setMessage(data.alreadyUsed
          ? 'استُعمل هذا المسار سابقًا ولا يمكن إعادة استعماله.'
          : 'أدخل رمز إذن المالك واختر كلمة مرور جديدة مرة واحدة لحسابات QA الخمسة.')
      })
      .catch((error) => setMessage(error instanceof Error ? error.message : 'المسار غير متاح'))
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (password !== confirm) {
      setMessage('كلمتا المرور غير متطابقتين.')
      return
    }
    setBusy(true)
    setMessage('جارٍ تحديث حسابات QA الخمسة…')
    try {
      const response = await fetch('/api/qa-campus-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, authorizationCode }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'تعذر التنفيذ')
      setAuthorizationCode('')
      setPassword('')
      setConfirm('')
      setDone(true)
      setStatus({ ready: false, alreadyUsed: true, accounts: data.accounts || 5 })
      setMessage('تم. صارت كلمة المرور الجديدة صالحة لحسابات QA الخمسة، وأُبطلت جلساتها السابقة.')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'تعذر التنفيذ')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main dir="rtl" style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 20, background: '#f7f3ea', color: '#172033' }}>
      <section style={{ width: 'min(460px, 100%)', background: '#fff', border: '1px solid #e3d8bd', borderRadius: 20, padding: 24, boxShadow: '0 18px 50px rgba(23,32,51,.12)' }}>
        <h1 style={{ margin: '0 0 10px', fontSize: 24 }}>تهيئة حسابات QA للمقر</h1>
        <p style={{ lineHeight: 1.8, margin: '0 0 18px' }}>{message}</p>
        {status?.ready && !done ? (
          <form onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
            <label>
              رمز إذن المالك
              <input
                type="password"
                autoComplete="one-time-code"
                minLength={16}
                maxLength={128}
                required
                value={authorizationCode}
                onChange={(event) => setAuthorizationCode(event.target.value)}
                style={{ width: '100%', marginTop: 6, padding: 12, borderRadius: 10, border: '1px solid #cbd5e1' }}
              />
            </label>
            <label>
              كلمة المرور الجديدة
              <input
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={128}
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                style={{ width: '100%', marginTop: 6, padding: 12, borderRadius: 10, border: '1px solid #cbd5e1' }}
              />
            </label>
            <label>
              تأكيد كلمة المرور
              <input
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={128}
                required
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                style={{ width: '100%', marginTop: 6, padding: 12, borderRadius: 10, border: '1px solid #cbd5e1' }}
              />
            </label>
            <button
              type="submit"
              disabled={busy}
              style={{ padding: 13, border: 0, borderRadius: 10, background: '#172033', color: '#fff', fontWeight: 700, cursor: busy ? 'wait' : 'pointer' }}
            >
              {busy ? 'جارٍ التنفيذ…' : 'تحديث الحسابات الخمسة مرة واحدة'}
            </button>
          </form>
        ) : null}
      </section>
    </main>
  )
}
