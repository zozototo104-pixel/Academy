type MediaTrackLike = { kind: string; enabled: boolean; stop: () => void }
type MediaStreamLike = {
  getTracks: () => MediaTrackLike[]
  getAudioTracks: () => MediaTrackLike[]
  getVideoTracks: () => MediaTrackLike[]
}
type GetUserMedia = (constraints: { audio: boolean; video: boolean }) => Promise<MediaStreamLike>

export type MeetingMediaResult<T extends MediaStreamLike = MediaStreamLike> = {
  stream: T | null
  audio: boolean
  video: boolean
}

/**
 * Camera and microphone are independent choices. A combined request can
 * fail because only one device was denied/absent, so preserve whichever
 * side the browser will grant before falling back to listen-only.
 */
export async function acquireMeetingMedia<T extends MediaStreamLike>(
  getUserMedia: GetUserMedia,
  shouldContinue: () => boolean = () => true,
): Promise<MeetingMediaResult<T>> {
  const attempts = [
    { audio: true, video: true },
    { audio: true, video: false },
    { audio: false, video: true },
  ]
  for (const constraints of attempts) {
    // Leaving/unmounting during one permission request must not start the
    // next partial-media request after the guest has already gone.
    if (!shouldContinue()) break
    try {
      const stream = await getUserMedia(constraints) as T
      if (!shouldContinue()) {
        stream.getTracks().forEach((track) => track.stop())
        break
      }
      const audio = stream.getAudioTracks().length > 0
      const video = stream.getVideoTracks().length > 0
      if (audio || video) return { stream, audio, video }
      stream.getTracks().forEach((track) => track.stop())
    } catch {
      // Try the next partial-media combination; listen-only is valid.
    }
  }
  return { stream: null, audio: false, video: false }
}
