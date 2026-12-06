import { beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const evidence = 'A complete source excerpt. '.repeat(18) + 'Complete last sentence.'
const reason = 'A full independent explanation. '.repeat(12) + 'Final verifier detail.'
const verifiedAt = '2026-12-06T16:15:04.800Z'
let allowed = true
let denyBook = false
let bookQueries = 0
let reviewNotes: string | null
mock.module('@/lib/auth', () => ({ requireAdmin: async () => { if (!allowed) throw new Error('UNAUTHORIZED') } }))
mock.module('@/lib/db', () => ({ db: {
  questionBankItem: { findUnique: async () => ({ id: 'q', programId: 'own', bookId: 'b', sourceBookTitle: null, sourceLocator: 'Chapter 2', sourceEvidence: evidence, reviewNotes }) },
  book: { findFirst: async ({ where }: { where: { id: string; programId: string } }) => {
    bookQueries++
    expect(where).toEqual({ id: 'b', programId: 'own' })
    return denyBook ? null : { title: 'Linked title' }
  } },
} }))
const { GET } = await import('../../src/app/api/admin/question-bank/[id]/route')
const request = () => GET(new NextRequest('http://localhost/api/admin/question-bank/q'), { params: Promise.resolve({ id: 'q' }) })

beforeEach(() => {
  allowed = true
  denyBook = false
  bookQueries = 0
  reviewNotes = JSON.stringify({ verifier: { provider: 'fixture-provider', model: 'fixture-model', verifiedAt, reason, pending: false } })
})

test('admin question detail returns full proof and structured reviewer metadata, not a compact-list excerpt', async () => {
  const response = await request()
  expect(response.status).toBe(200)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  const { item } = await response.json()
  expect(item.sourceEvidence).toBe(evidence)
  expect(item.sourceBookTitle).toBeNull()
  expect(item.linkedBookTitle).toBe('Linked title')
  expect(item.verification).toMatchObject({ reason, verifiedAt, provider: 'fixture-provider', model: 'fixture-model', pending: false })
})

test('does not treat a legacy free-text note as a verifier result or invent a missing book title', async () => {
  reviewNotes = 'unstructured comment'
  denyBook = true
  const { item } = await (await request()).json()
  expect(item.verification).toBeNull()
  expect(item.linkedBookTitle).toBeNull()
})

test('keeps the expanded question evidence admin-only', async () => {
  allowed = false
  expect((await request()).status).toBe(401)
  expect(bookQueries).toBe(0)
})
