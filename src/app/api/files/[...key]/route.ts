import { NextRequest } from 'next/server'
import { handleStorageFileGet } from '@/lib/storage-file-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 30

export async function GET(req: NextRequest, context: { params: Promise<{ key?: string[] }> }) {
  return handleStorageFileGet(req, context)
}
