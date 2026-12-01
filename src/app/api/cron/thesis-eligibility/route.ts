import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { runCronStage } from '@/lib/cron-stage'
import { reconcileThesisEligibilityNotices } from '@/lib/thesis-eligibility-notices'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 })
  }
  // Existing academic-lifecycle dispatch delivers the durable outbox events.
  const stage = await runCronStage(db, 'thesis-eligibility', () => reconcileThesisEligibilityNotices(db, { budgetMs: 20_000 }))
  return NextResponse.json(stage, { status: stage.errors ? 503 : stage.busy ? 202 : 200 })
}
