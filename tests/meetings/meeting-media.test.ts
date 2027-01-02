import { describe, expect, test } from 'bun:test'
import { acquireMeetingMedia } from '@/lib/meeting-media'

function stream(kinds: string[]) {
  const tracks = kinds.map((kind) => ({ kind, enabled: true, stop: () => {} }))
  return {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((track) => track.kind === 'audio'),
    getVideoTracks: () => tracks.filter((track) => track.kind === 'video'),
  }
}

describe('partial meeting media', () => {
  test('camera denied preserves microphone', async () => {
    const calls: any[] = []
    const result = await acquireMeetingMedia(async (constraints) => {
      calls.push(constraints)
      if (constraints.video) throw new Error('camera denied')
      return stream(['audio'])
    })
    expect(calls).toEqual([
      { audio: true, video: true },
      { audio: true, video: false },
    ])
    expect(result).toMatchObject({ audio: true, video: false })
    expect(result.stream).not.toBeNull()
  })

  test('microphone denied preserves camera', async () => {
    const calls: any[] = []
    const result = await acquireMeetingMedia(async (constraints) => {
      calls.push(constraints)
      if (constraints.audio) throw new Error('microphone denied')
      return stream(['video'])
    })
    expect(calls).toEqual([
      { audio: true, video: true },
      { audio: true, video: false },
      { audio: false, video: true },
    ])
    expect(result).toMatchObject({ audio: false, video: true })
  })

  test('cancelling during a denied attempt starts no further media attempt', async () => {
    const calls: any[] = []
    let active = true
    const result = await acquireMeetingMedia(async (constraints) => {
      calls.push(constraints)
      active = false // guest leaves while the permission request is pending
      throw new Error('denied after leaving')
    }, () => active)
    expect(calls).toEqual([{ audio: true, video: true }])
    expect(result).toEqual({ stream: null, audio: false, video: false })
  })

  test('cancelling during a granted attempt stops its tracks and starts no retry', async () => {
    const calls: any[] = []
    let stopped = 0
    let active = true
    const granted = stream(['audio'])
    granted.getTracks().forEach((track) => { track.stop = () => { stopped += 1 } })
    const result = await acquireMeetingMedia(async (constraints) => {
      calls.push(constraints)
      active = false
      return granted
    }, () => active)
    expect(calls).toEqual([{ audio: true, video: true }])
    expect(stopped).toBe(1)
    expect(result).toEqual({ stream: null, audio: false, video: false })
  })

  test('both denied is listen-only, not an entry failure', async () => {
    const result = await acquireMeetingMedia(async () => { throw new Error('denied') })
    expect(result).toEqual({ stream: null, audio: false, video: false })
  })
})
