import { AUTO_PURPOSES } from '../../src/lib/ai-auto-mode'
import { readinessKeyScope, verdict } from '../../src/lib/ai-auto-readiness'

// Positive evidence for synthetic keys only. Cost policy is set separately.
export function readyFixture(...keys: string[]) {
  const at = Date.now()
  return JSON.stringify({ ...verdict('READY', 'probe', at, undefined, readinessKeyScope(keys)),
    checks: Object.fromEntries(AUTO_PURPOSES.map(purpose => [purpose, at])) })
}
