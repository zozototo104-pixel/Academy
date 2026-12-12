// Recognize Zoom by its actual host as well as its configured provider.
// Legacy lectures labelled OTHER must not bypass the embedded-room policy.
export function lectureUsesZoom(provider: string | null | undefined, raw: string | null | undefined): boolean {
  if (provider === 'ZOOM_EXTERNAL') return false
  if (provider === 'ZOOM') return true
  try {
    const host = new URL(raw || '').hostname.toLowerCase().replace(/\.$/, '')
    return host === 'zoom.us' || host.endsWith('.zoom.us')
  } catch { return false }
}

type ZoomDeviceHints = { userAgent?: string; platform?: string; maxTouchPoints?: number }

// Component View remains the desktop default even in a narrow browser window.
// iPadOS can identify itself with a desktop Macintosh UA instead of iPad.
export function preferZoomClientView(device: ZoomDeviceHints, coarseTouch = false): boolean {
  const ua = device.userAgent ?? ''
  const touch = (device.maxTouchPoints ?? 0) > 0
  return /Android|iPhone|iPad|iPod/i.test(ua)
    || ((device.platform === 'MacIntel' || /Macintosh/i.test(ua)) && (device.maxTouchPoints ?? 0) > 1)
    || (touch && coarseTouch)
}
