import { describe, expect, test } from 'bun:test'
import { configureMeetingPeerTracks } from '@/lib/meeting-peer'

function peer(existingKinds: string[] = []) {
  const added: string[] = []
  const transceivers: Array<{ kind: string; direction: string }> = []
  return {
    added,
    transceivers,
    addTrack(track: { kind: string }) { added.push(track.kind) },
    addTransceiver(kind: string, init: { direction: 'recvonly' }) {
      transceivers.push({ kind, direction: init.direction })
    },
    getTransceivers() {
      return existingKinds.map((kind) => ({ receiver: { track: { kind } } }))
    },
  }
}
const stream = (kinds: string[]) => ({ getTracks: () => kinds.map((kind) => ({ kind })) })

describe('meeting peer receive directions', () => {
  test('audio-only initiator requests video reception without duplicating audio', () => {
    const pc = peer()
    configureMeetingPeerTracks(pc, stream(['audio']), true)
    expect(pc.added).toEqual(['audio'])
    expect(pc.transceivers).toEqual([{ kind: 'video', direction: 'recvonly' }])
  })

  test('video-only initiator requests audio reception', () => {
    const pc = peer()
    configureMeetingPeerTracks(pc, stream(['video']), true)
    expect(pc.transceivers).toEqual([{ kind: 'audio', direction: 'recvonly' }])
  })

  test('listen-only initiator requests both kinds', () => {
    const pc = peer()
    configureMeetingPeerTracks(pc, null, true)
    expect(pc.added).toEqual([])
    expect(pc.transceivers).toEqual([
      { kind: 'audio', direction: 'recvonly' },
      { kind: 'video', direction: 'recvonly' },
    ])
  })

  test('full-media initiator and any answerer add no recvonly transceiver', () => {
    const full = peer()
    configureMeetingPeerTracks(full, stream(['audio', 'video']), true)
    expect(full.transceivers).toEqual([])

    const answerer = peer()
    configureMeetingPeerTracks(answerer, null, false)
    expect(answerer.transceivers).toEqual([])
  })

  test('an existing transceiver kind is never duplicated', () => {
    const pc = peer(['video'])
    configureMeetingPeerTracks(pc, stream(['audio']), true)
    expect(pc.transceivers).toEqual([])
  })
})
