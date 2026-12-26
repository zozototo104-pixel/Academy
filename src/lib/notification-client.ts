import { api, useAppStore, type AppUser } from '@/lib/store'

export const notificationReset = 'aact:notification-reset'
export const notificationRefresh = 'aact:notification-refresh'

// A different tab may have replaced the session cookie since the UI rendered.
export function notificationRequest<T>(viewer: AppUser | null, url: string, body?: string) {
  return forNotificationViewer(viewer, headers => api<T>(url, {
    headers,
    clearUserOnUnauthorized: false,
    ...(body !== undefined ? { method: 'PATCH', body, retry: false } : {}),
  }))
}

export async function forNotificationViewer<T>(viewer: AppUser | null, send: (headers: Record<string, string>) => Promise<T>) {
  if (!viewer) throw new Error('Missing notification viewer')
  let invalidated = false
  const sameViewer = () => {
    const user = useAppStore.getState().user
    return user?.id === viewer.id && user.role === viewer.role
  }
  const current = () => !invalidated && sameViewer()
  if (!current()) throw new Error('Notification viewer changed')
  // Invalidate even on A→B→A and on a reset with the same account. Each
  // in-flight request owns only its original notification view generation.
  const invalidate = () => { invalidated = true }
  const unsubscribe = useAppStore.subscribe(() => { if (!sameViewer()) invalidate() })
  if (typeof window !== 'undefined') window.addEventListener(notificationReset, invalidate)
  try {
    const result = await send({
      'X-Notification-Viewer': encodeURIComponent(JSON.stringify([viewer.id, viewer.role])),
    })
    if (!current()) throw new Error('Notification viewer changed')
    return result
  } catch (error) {
    const status = (error as { status?: number } | null)?.status
    if (current() && status && [401, 403, 409].includes(status)) {
      // Preserve the existing logout behavior for a current expired session,
      // but never let an older notification response clear another user.
      if (status === 401) useAppStore.setState({ user: null })
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(notificationReset))
    }
    throw error
  } finally {
    unsubscribe()
    if (typeof window !== 'undefined') window.removeEventListener(notificationReset, invalidate)
  }
}
