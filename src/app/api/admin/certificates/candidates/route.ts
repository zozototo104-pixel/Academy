import { NextRequest, NextResponse } from 'next/server'
import { certificateCandidates } from '@/lib/certificate-candidates'
import { requireAdmin } from '@/lib/auth'
import { cleanAdminQuery } from '@/lib/admin-query'
export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const sp = req.nextUrl.searchParams
    const search = cleanAdminQuery(sp.get('search'))
    const limit = Math.min(Math.max(Number(sp.get('limit') || 80), 10), 150)
    return NextResponse.json(await certificateCandidates(search, limit), { headers: { 'Cache-Control': 'no-store' } })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    console.error('certificate candidates error:', e)
    return NextResponse.json({ error: 'تعذر تحميل مرشحي الشهادات' }, { status: 500 })
  }
}
