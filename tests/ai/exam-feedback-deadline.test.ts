/// <reference types="bun-types" />
import { describe, expect, mock, test } from 'bun:test'

// Optional AI commentary runs only after the grade is saved. A slow
// provider chain must give up inside one total budget so the submit
// response keeps the stored fallback instead of waiting on the provider.
let behavior: 'slow' | 'fast' = 'fast'
let lastOpts: Record<string, unknown> | null = null

mock.module('z-ai-web-dev-sdk', () => ({ default: { create: async () => ({}) } }))
mock.module('@/lib/gemini', () => ({
  ensureGeminiKey: () => {},
  geminiComplete: async () => '',
  isAuthError: () => false,
  isQuotaError: () => false,
  isModelUnavailableError: () => false,
  isInvalidArgumentError: () => false,
}))
mock.module('@/lib/db', () => ({ db: {} }))
mock.module('@/lib/settings', () => ({ getSettings: async () => ({}) }))
mock.module('@/lib/text-ai', () => ({
  textAiComplete: async () => '',
  isTextAiAutoModeEnabled: async () => false,
  textAiCompleteJson: async (opts: Record<string, unknown>) => {
    lastOpts = opts
    if (behavior === 'slow') await new Promise((resolve) => setTimeout(resolve, 2_000))
    return JSON.stringify({ summary: 'تعليق', strengths: ['قوة'], improvements: ['تحسين'] })
  },
}))

const { generateOverallFeedback, EXAM_FEEDBACK_BUDGET_MS } = await import('../../src/lib/ai')

describe('exam feedback deadline', () => {
  test('a slow provider gives up inside the budget instead of delaying the response', async () => {
    behavior = 'slow'
    const started = Date.now()
    await expect(generateOverallFeedback('برنامج', 80, true, [], undefined, 60)).rejects.toThrow('OVERALL_FEEDBACK_TIMEOUT')
    expect(Date.now() - started).toBeLessThan(1_000)
    // The router gets the same deadline, so its in-flight fetch is aborted
    // and no later provider attempt can spend after the response moved on.
    expect(Number(lastOpts?.deadlineMs)).toBeGreaterThanOrEqual(started)
    expect(Number(lastOpts?.deadlineMs)).toBeLessThanOrEqual(started + 500)
    expect(lastOpts?.timeoutMs).toBe(60)
    expect(lastOpts?.taskType).toBe('EXAM_FEEDBACK')
  })

  test('a fast provider still returns the parsed commentary', async () => {
    behavior = 'fast'
    const result = await generateOverallFeedback('برنامج', 80, true, ['نقطة'])
    expect(result).toEqual({ summary: 'تعليق', strengths: ['قوة'], improvements: ['تحسين'] })
    expect(lastOpts?.timeoutMs).toBe(EXAM_FEEDBACK_BUDGET_MS)
  })
})
