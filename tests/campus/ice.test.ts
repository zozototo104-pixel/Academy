import { test, expect } from 'bun:test'
import { createHmac, randomBytes } from 'node:crypto'
import { campusIceConfig } from '../../src/lib/campus-ice'
import { encryptSecret } from '../../src/lib/secret-crypto'

test('no subscription uses platform STUN defaults, including on invalid input', () => {
  for (const STUN_URLS of ['', 'https://invalid,turn:invalid,stun:invalid:99999']) {
    const ice = campusIceConfig('alias', { STUN_URLS }, {})
    expect(ice.iceServers).toEqual([{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }])
    expect(ice.iceTransportPolicy).toBe('all')
  }
})
test('admin STUN changes override fallback and incomplete TURN entries are ignored', () => {
  const config = campusIceConfig(
    'alias',
    { STUN_URLS: 'stun:a.test, stun:b.test:3478,stun:a.test', TURN_URL: 'turn:example.test' },
    { NEXT_PUBLIC_CAMPUS_STUN_URL: 'stun:old.test', TURN_USERNAME: 'wrong', TURN_CREDENTIAL: 'wrong' },
  )
  expect(config.iceServers).toEqual([{ urls: ['stun:a.test', 'stun:b.test:3478'] }])
})
test('admin TURN supports encrypted legacy password and prioritizes temporary authentication', () => {
  const previous = process.env.AACT_SECRETS_KEY
  try {
    process.env.AACT_SECRETS_KEY = randomBytes(32).toString('base64')
    const settings = {
      TURN_URL: 'turn:one.test:3478',
      TURN_TCP_URL: 'turns:two.test:5349?transport=tcp',
      TURN_USERNAME: 'legacy',
      TURN_CREDENTIAL: encryptSecret('password'),
    }
    const urls = [settings.TURN_URL, settings.TURN_TCP_URL]
    expect(campusIceConfig('alias', settings, {}).iceServers?.[1]).toEqual({
      urls,
      username: 'legacy',
      credential: 'password',
    })
    const config = campusIceConfig(
      'alias',
      { ...settings, TURN_REST_SECRET: encryptSecret('example-key'), TURN_TTL_SECONDS: '900' },
      {},
    )
    const relay = config.iceServers![1]
    expect(relay.username).toMatch(/^\d+:alias$/)
    expect(relay.credential).toBe(createHmac('sha1', 'example-key').update(relay.username!).digest('base64'))
    expect(JSON.stringify(config)).not.toMatch(/example-key|legacy|password|enc:v1:/)
    expect(config.iceServers).toHaveLength(2)
  } finally {
    if (previous === undefined) delete process.env.AACT_SECRETS_KEY
    else process.env.AACT_SECRETS_KEY = previous
  }
})
test('existing campus-only relay retains its enforced transport policy', () => {
  const config = campusIceConfig('alias', {}, { CAMPUS_TURN_URL: 'turn:relay.test', CAMPUS_TURN_SECRET: 'secret' })
  expect(config.iceTransportPolicy).toBe('relay')
  expect(config.iceServers).toHaveLength(1)
  expect(config.iceServers?.[0].urls).toEqual(['turn:relay.test'])
})
