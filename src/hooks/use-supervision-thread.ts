'use client'

import { useEffect, useRef, useState } from 'react'
import { api, type ApiError } from '@/lib/store'
import { mergeSupervisionMessages, reconcileLatestSupervisionPage } from '@/lib/supervision-message-order'

type Scope = 'ADMIN' | 'SUPERVISION'
type Row = { id: string; createdAt: string }
type Page<T extends Row> = { messages: T[]; olderMessagesBefore?: string | null }

export function useSupervisionThread<T extends Row>(admissionId: string | undefined, scope: Scope = 'SUPERVISION') {
  const url = admissionId ? '/api/supervisor/messages?' + new URLSearchParams({ admissionId, scope }) : ''
  const [result, setResult] = useState<{ url: string; page?: Page<T>; error?: string } | null>(null)
  const [readingOlder, setReadingOlder] = useState<{ url: string; request: AbortController } | null>(null)
  const [version, setVersion] = useState(0)
  const older = useRef<AbortController | null>(null)
  const latest = result?.url === url ? result : null

  useEffect(() => {
    if (!url) return
    const request = new AbortController()
    api<Page<T>>(url, { signal: request.signal })
      .then((page) => {
        if (request.signal.aborted) return
        setResult((previous) => {
          const sameThread = previous?.url === url ? previous.page : undefined
          return {
            url,
            page: scope === 'SUPERVISION' && sameThread ? reconcileLatestSupervisionPage(sameThread, page) : page,
          }
        })
      })
      .catch((error: unknown) => {
        if (!request.signal.aborted) setResult({ url, error: error instanceof Error ? error.message : 'تعذر تحميل المحادثة' })
      })
    return () => request.abort()
  }, [url, scope, version])

  useEffect(() => () => {
    older.current?.abort()
    older.current = null
  }, [url])

  const loadOlder = async () => {
    const before = latest?.page?.olderMessagesBefore
    if (scope !== 'SUPERVISION' || !before || older.current) return
    const request = new AbortController()
    older.current = request
    setReadingOlder({ url, request })
    try {
      const page = await api<Page<T>>(url + '&before=' + encodeURIComponent(before), { signal: request.signal })
      if (!request.signal.aborted) {
        setResult((result) => result?.url === url && result.page?.olderMessagesBefore === before
          ? { url, page: { messages: mergeSupervisionMessages(page.messages, result.page.messages), olderMessagesBefore: page.olderMessagesBefore } }
          : result)
      }
    } catch (error) {
      if (!request.signal.aborted) {
        const status = (error as ApiError)?.status
        setResult((result) => result?.url === url ? {
          ...result,
          page: status === 401 || status === 403 ? undefined : result.page,
          error: 'تعذر تحميل الرسائل الأقدم',
        } : result)
      }
    } finally {
      if (older.current === request) older.current = null
      setReadingOlder((current) => current?.request === request ? null : current)
    }
  }

  function refresh() { setVersion((value) => value + 1) }

  return { messages: latest?.page?.messages ?? null, error: latest?.error,
    canLoadOlder: scope === 'SUPERVISION' && !!latest?.page?.olderMessagesBefore,
    loadingOlder: !!url && readingOlder?.url === url, loadOlder, refresh }
}
