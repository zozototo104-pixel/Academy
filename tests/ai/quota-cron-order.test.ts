import { expect, test } from 'bun:test'

// Isolate imports, environment and network traps from other router tests.
for (const scenario of ['unauthorized', 'off', 'claim-busy', 'no-providers', 'maintenance-error']) {
  test('authorized quota maintenance order: ' + scenario, () => {
    const child = Bun.spawnSync([process.execPath, '-e', String.raw`
import { mock } from 'bun:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
const scenario = process.env.SCENARIO
const events = []
const forbidden = () => { events.push('unexpected dispatch'); throw Error('unexpected dispatch') }
globalThis.fetch = forbidden
mock.module('@/lib/db', () => ({ db: { setting: {
  async findUnique({where:{key}}) {
    events.push(key)
    if (key === 'AI_AUTO_MODE_ENABLED') return {value: scenario === 'off' || scenario === 'maintenance-error' ? '0' : '1'}
    if (scenario === 'maintenance-error') throw Error('fixture database unavailable')
    return null
  },
  async findFirst({where}) { events.push(where.key.startsWith); return null },
} } }))
mock.module('@/lib/ai-auto-refresh', () => ({
  AI_AUTO_LAST_REFRESH_KEY: 'last', ROUND_ROBIN_PROVIDERS: [],
  callPinnedAutoProbeModel: forbidden, runAutoRefresh: forbidden,
  async claimAiAutoRefreshRun() { events.push('claim'); return scenario !== 'claim-busy' },
}))
mock.module('@/lib/text-ai', () => ({
  CUSTOM_AI_PROVIDERS_SETTING: 'custom', parseCustomTextAiProviders: () => [],
  textAiAutoCapabilitiesForProvider: forbidden, textAiStaticTextModels: forbidden,
  async textAiAutoConfiguredProviders() { events.push('configured'); return [] },
}))
mock.module('@/lib/ai-stage-profiles', () => ({ resolveEffectiveStageProfile: forbidden }))
const {GET} = await import('./src/app/api/cron/ai-auto-refresh/route')
const response = await GET(new NextRequest('https://fixture.invalid/api/cron/ai-auto-refresh', {
  headers: {authorization: scenario === 'unauthorized' ? 'Bearer wrong' : 'Bearer fixture'},
}))
const body = await response.json()
if (scenario === 'unauthorized') {
  assert.equal(response.status, 401)
  assert.deepEqual(events, [])
  assert.equal(body.quotaMaintenance, undefined)
} else {
  const failed = scenario === 'maintenance-error'
  const off = scenario === 'off' || failed
  const busy = scenario === 'claim-busy'
  assert.equal(response.status, 200)
  assert.deepEqual(events, [
    'AI_QUOTA_MAINTENANCE_V1:cursor', ...(failed ? [] : ['AI_QUOTA_LEASE_V1:']),
    'AI_AUTO_MODE_ENABLED', ...(off ? [] : ['claim']), ...(off || busy ? [] : ['custom', 'configured']),
  ])
  assert.deepEqual(body, {
    ok: true, skipped: off ? 'auto-mode-off' : busy ? true : 'no-configured-providers',
    quotaMaintenance: failed ? {unavailable:true} : {scanned:0, recovered:0, pruned:0, malformed:0},
  })
}
`], { env: { PATH: process.env.PATH, NODE_ENV: 'test', CRON_SECRET: 'fixture', SCENARIO: scenario }, stderr: 'pipe' })
    expect(child.exitCode, child.stderr.toString()).toBe(0)
  })
}
