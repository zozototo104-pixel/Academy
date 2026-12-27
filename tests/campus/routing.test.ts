import { expect, test } from 'bun:test'
import { autoBatches, autoCostTier, type AutoCandidate, type AutoPaidMode } from '../../src/lib/ai-auto-mode'
import { readinessKeyScope, readVerdict, verdict } from '../../src/lib/ai-auto-readiness'

test('regular campus CHAT inherits platform eligibility, cost classification and paid fallback', () => {
  const free: AutoCandidate = {provider:'A',model:'basic',costTier:'free',readiness:verdict('READY','probe')}
  const premium: AutoCandidate = {provider:'B',model:'premium',availability:'worked',readiness:verdict('READY','task')}
  premium.costTier = autoCostTier(premium,undefined,new Set(['premium']))
  expect(premium.costTier).toBe('paid')
  const route = (mode:AutoPaidMode, pool:AutoCandidate[]) =>
    autoBatches(['A','B'],pool,mode,false).flatMap(b=>b.models)
  const quota = { ...free,readiness:verdict('QUOTA','task') }
  expect(route('off',[premium,free])).toEqual(['basic'])
  expect(route('last_resort',[premium,free])).toEqual(['basic','premium'])
  expect(route('critical_first',[premium,free])).toEqual(['basic','premium'])
  expect(route('last_resort',[premium,quota])).toEqual(['premium'])
  expect(route('last_resort',[{...premium,readiness:verdict('PAYMENT_REQUIRED','task')},quota])).toEqual([])
  expect(autoCostTier({provider:'A',model:'unclassified'},undefined,new Set())).toBe('unknown')
})

test('temporary quota decisions do not carry across changed key sets or survive expiry', () => {
  const now=Date.now()
  const scope=readinessKeyScope(['synthetic-a'])
  const state=verdict('QUOTA','task',now,60000,scope)
  const raw=JSON.stringify(state)
  expect(readVerdict(raw,now,scope)?.state).toBe('QUOTA')
  expect(readVerdict(raw,now,readinessKeyScope(['synthetic-b']))).toBeFalsy()
  expect(readVerdict(raw,state.until+1,scope)).toBeFalsy()
})
