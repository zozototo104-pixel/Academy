type MeetingTrackLike = { kind: string }
type MeetingStreamLike<T extends MeetingTrackLike> = { getTracks: () => T[] }
type MeetingTransceiverLike = {
  sender?: { track?: MeetingTrackLike | null }
  receiver?: { track?: MeetingTrackLike | null }
}
type MeetingPeerLike<T extends MeetingTrackLike, S extends MeetingStreamLike<T>> = {
  addTrack: (track: T, stream: S) => unknown
  addTransceiver?: (kind: string, init: { direction: 'recvonly' }) => unknown
  getTransceivers?: () => MeetingTransceiverLike[]
}

/**
 * Add the guest's granted tracks, and — only for the offer initiator —
 * explicitly request reception of each missing kind. Without a recvonly
 * transceiver, an audio-only/video-only/listen-only initiator's SDP may
 * contain no m-line for the missing kind, so the remote side cannot send it
 * even though the UI promises the guest can hear/watch. The answerer needs
 * no pre-added transceivers: setRemoteDescription creates them from the
 * offer, and adding more here would duplicate m-lines.
 */
export function configureMeetingPeerTracks<T extends MeetingTrackLike, S extends MeetingStreamLike<T>>(
  pc: MeetingPeerLike<T, S>,
  stream: S | null,
  initiator: boolean,
): void {
  const tracks = stream?.getTracks() || []
  for (const track of tracks) {
    try { pc.addTrack(track, stream!) } catch { /* best-effort */ }
  }
  if (!initiator || !pc.addTransceiver) return
  const present = new Set(tracks.map((track) => track.kind))
  for (const transceiver of pc.getTransceivers?.() || []) {
    const kind = transceiver.sender?.track?.kind || transceiver.receiver?.track?.kind
    if (kind) present.add(kind)
  }
  for (const kind of ['audio', 'video']) {
    if (present.has(kind)) continue
    try { pc.addTransceiver(kind, { direction: 'recvonly' }) } catch { /* best-effort */ }
  }
}
