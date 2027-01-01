import { AsyncLocalStorage } from 'node:async_hooks'
import type { QuotaGroup } from './ai-quota-identity'

export const CAMPUS_CHAT_ATTEMPTS = 20

interface ChatBudget {
  readonly deadlineMs: number
  attempts: number
  spent: Map<string, number>
  limits: Map<string, number>
  stopped: Set<string>
  pools: QuotaGroup[]
}

const current = new AsyncLocalStorage<ChatBudget>()
export const campusChatBudget = () => current.getStore()

// Server-owned scope. Never accept counters or provider state from a client.
export function withCampusChatBudget<T>(deadlineMs: number, work: () => T): T {
  const parent = current.getStore()
  if (parent) return work()
  return current.run({ deadlineMs, attempts: 0, spent: new Map(), limits: new Map(), stopped: new Set(), pools: [] }, work)
}
