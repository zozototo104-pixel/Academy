'use client'
import { useEffect } from 'react'
// This only reflects an open classroom. Formal attendance remains with the lecturer.
export function useLectureSeat(id: string, zoom: boolean, external?: Window | null) {
  useEffect(() => {
    if (!id || !globalThis.crypto?.randomUUID) return
    const tab = crypto.randomUUID(),
      url = '/api/campus/board?id=' + encodeURIComponent(id)
    let departed = false,
      running = false
    const send = (action: string) =>
      fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({ action, tab, zoom, platform: true }),
      }).catch(() => null)
    function leave() {
      if (departed) return
      departed = true
      void send('leave')
    }
    async function beat() {
      if (external?.closed) {
        leave()
        return
      }
      if (departed || running) return
      running = true
      const r = await send('pulse')
      running = false
      if (departed && r?.ok) void send('leave')
    }
    void beat()
    const timer = setInterval(beat, 12000)
    window.addEventListener('pagehide', leave)
    return () => {
      clearInterval(timer)
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [id, zoom, external])
}
