import { expect, test } from 'bun:test'
import { thesisCiDiagnosticEnabled, thesisCiFailureCode } from '../../src/lib/thesis-ci-diagnostics'

test('the diagnostic requires the explicitly opted-in loopback CI model fixture', () => {
  const env = { NODE_ENV: 'test' as const, CI: 'true', AACT_CI_THESIS_DIAGNOSTICS: '1', OPENAI_BASE_URL: 'http://127.0.0.1:4318/v1' }
  expect(thesisCiDiagnosticEnabled(env)).toBe(true)
  expect(thesisCiDiagnosticEnabled({ ...env, CI: 'false' })).toBe(false)
  expect(thesisCiDiagnosticEnabled({ ...env, OPENAI_BASE_URL: 'https://production.example.test/v1' })).toBe(false)
  expect(thesisCiDiagnosticEnabled({ ...env, OPENAI_BASE_URL: 'not-a-url' })).toBe(false)
  expect(thesisCiDiagnosticEnabled({ ...env, AACT_CI_THESIS_DIAGNOSTICS: '0' })).toBe(false)
})
test('thesis CI emits only fixed buckets for failures, never provider or input text', () => {
  expect(thesisCiFailureCode(new Error('THESIS_CHUNK_EXCEEDS_INPUT_LIMIT'))).toBe('CHUNK_TOO_LONG')
  expect(thesisCiFailureCode(Object.assign(new Error('fixture'), { code: 'TEXT_AI_RUN_TIMEOUT' }))).toBe('DEADLINE')
  expect(thesisCiFailureCode(new Error('TEXT_AI_ROUTER_FAILED || تخطّى: MODEL (COOLDOWN_MODEL)'))).toBe('COOLDOWN')
  expect(thesisCiFailureCode(new Error('TEXT_AI_ROUTER_FAILED || تخطّى: MODEL (ALL_MODELS_SKIPPED)'))).toBe('NO_CANDIDATE')
  expect(thesisCiFailureCode(Object.assign(new Error('private text'), { status: 401 }))).toBe('PROVIDER_AUTH')
  expect(thesisCiFailureCode(new Error('private text for fixture@example.test'))).toBe('UNKNOWN')
})
