import { test, expect } from 'bun:test'
import { createHmac, randomBytes } from 'node:crypto'
import { campusIceConfig, relayAudio } from '../../src/lib/campus-ice'
import { encryptSecret } from '../../src/lib/secret-crypto'

const url = 'turns:relay.test:5349?transport=tcp'
const approval = { CAMPUS_APPROVED_TURN_URLS: url }
const temporary = { TURN_URL: url, TURN_REST_SECRET: 'test-only', TURN_TTL_SECONDS: '3600' }
test('campus voice stays off for STUN, shared passwords, and unapproved relays', () => {
  for (const config of [
    {},
    { STUN_URLS: 'stun:test.invalid' },
    { TURN_URL: url, TURN_USERNAME: 'test', TURN_CREDENTIAL: 'dummy' },
    { ...temporary, TURN_URL: 'turn:unapproved.test' },
  ])
    expect(campusIceConfig('a', 'call', config, approval)).toBeUndefined()
  expect(campusIceConfig('a', 'call', temporary, {})).toBeUndefined()
  expect(campusIceConfig('a', 'call', {}, { CAMPUS_TURN_URL: url, CAMPUS_TURN_SECRET: 'dummy' })).toBeUndefined()
})
test('only approved relay endpoints with short per-participant, per-call credentials', () => {
  const previous = process.env.AACT_SECRETS_KEY
  try {
    process.env.AACT_SECRETS_KEY = randomBytes(32).toString('base64')
    const config = {
      ...temporary,
      TURN_REST_SECRET: encryptSecret('test-only'),
      TURN_TCP_URL: 'turn:unapproved.test',
      TURN_CREDENTIAL: 'legacy',
    }
    const ice = campusIceConfig('alias', 'call', config, approval)!
    expect(ice.iceTransportPolicy).toBe('relay')
    expect(ice.iceServers).toHaveLength(1)
    const relay = ice.iceServers![0]
    expect(relay.urls).toEqual([url])
    expect(Number(relay.username!.split(':')[0])).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 900)
    expect(relay.credential).toBe(createHmac('sha1', 'test-only').update(relay.username!).digest('base64'))
    expect(JSON.stringify(ice)).not.toMatch(/test-only|alias|legacy|enc:v1:/)
    for (const [participant, call] of [
      ['alias', 'new'],
      ['someone', 'call'],
    ])
      expect(campusIceConfig(participant, call, config, approval)?.iceServers?.[0].username).not.toBe(
        relay.username,
      )
  } finally {
    if (previous === undefined) delete process.env.AACT_SECRETS_KEY
    else process.env.AACT_SECRETS_KEY = previous
  }
})
test('direct and mixed ICE candidates cannot be forwarded as private audio', () => {
  const sdp = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n'
  const candidate = 'a=candidate:0 1 UDP 100 192.0.2.1 30000 typ relay\r\n'
  expect(relayAudio(sdp)).toBe(false)
  expect(relayAudio(sdp + candidate)).toBe(true)
  for (const type of ['host', 'srflx', 'prflx'])
    expect(relayAudio(sdp + candidate + candidate.replace('relay', type))).toBe(false)
})
