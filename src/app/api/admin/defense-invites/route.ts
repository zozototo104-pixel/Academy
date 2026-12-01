import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { createDefenseGuestInvite, defenseGuestInviteProblem } from '@/lib/defense-invites'
import { loadDefenseRoomResearch, managedGuestLinkValid } from '@/lib/managed-defense-room'
import { closeDefenseConnections } from '@/lib/defense-connection-evidence'
import { lockedResearch, ResearchError } from '@/lib/thesis-supervision'

// إدارة دعوات المناقشين الخارجيين لقاعة المناقشة (أدمن فقط).
// الرابط النصي يُعاد مرة واحدة عند الإنشاء — المخزّن هاشه فقط فلا يمكن استرجاعه لاحقاً.

function publicInvite(invite: any) {
  return {
    id: invite.id,
    thesisId: invite.thesisId,
    sessionId: invite.sessionId ?? null,
    name: invite.name,
    role: invite.role,
    expiresAt: invite.expiresAt,
    revokedAt: invite.revokedAt,
    lastJoinedAt: invite.lastJoinedAt,
    createdAt: invite.createdAt,
    status: defenseGuestInviteProblem(invite) === 'REVOKED' ? 'REVOKED' : defenseGuestInviteProblem(invite) === 'EXPIRED' ? 'EXPIRED' : 'ACTIVE',
  }
}

export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const thesisId = req.nextUrl.searchParams.get('thesisId')
    if (!thesisId) return NextResponse.json({ error: 'معرف البحث مطلوب' }, { status: 400 })
    const thesis = await loadDefenseRoomResearch(db, thesisId)
    if (!thesis) return NextResponse.json({ error: 'البحث غير موجود' }, { status: 404 })
    const session = thesis.defenseSessions?.[0]
    const invites = await db.defenseGuestInvite.findMany({
      where: { thesisId, sessionId: session?.id ?? null },
      orderBy: { createdAt: 'desc' },
      take: 50,
    })
    return NextResponse.json({ invites: invites.map(publicInvite) })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED' || e?.message === 'FORBIDDEN') {
      return NextResponse.json({ error: 'صلاحيات غير كافية' }, { status: 403 })
    }
    console.error('defense invites GET error:', e)
    return NextResponse.json({ error: 'خطأ في جلب الدعوات' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const body = await req.json()
    const thesisId = String(body.thesisId || '')
    const name = String(body.name || '').trim().slice(0, 80)
    const role = body.role === 'AGENT' ? 'AGENT' : 'COMMITTEE'
    if (!thesisId || !name) return NextResponse.json({ error: 'اسم المناقش ومعرف البحث مطلوبان' }, { status: 400 })
    const thesis = await loadDefenseRoomResearch(db, thesisId)
    if (!thesis) return NextResponse.json({ error: 'البحث غير موجود' }, { status: 404 })
    const session = thesis.defenseSessions?.[0]
    if (session ? body.sessionId !== session.id || !managedGuestLinkValid(thesis, session, { thesisId, sessionId: session.id }) : !!body.sessionId) {
      return NextResponse.json({ error: 'حدد محاولة المناقشة الحالية قبل إنشاء الدعوة' }, { status: 409 })
    }

    // الانتهاء الافتراضي: يومان بعد موعد المناقشة (أو ٧ أيام من الآن إن لم تُجدول بعد)، بسقف ٣٠ يوماً
    let expiresAt: Date
    if (body.expiresAt) {
      expiresAt = new Date(body.expiresAt)
      if (Number.isNaN(expiresAt.getTime())) return NextResponse.json({ error: 'تاريخ انتهاء غير صالح' }, { status: 400 })
    } else if (thesis.defenseDate) {
      expiresAt = new Date(new Date(thesis.defenseDate).getTime() + 2 * 24 * 60 * 60 * 1000)
    } else {
      expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    }
    if (expiresAt.getTime() <= Date.now()) return NextResponse.json({ error: 'تاريخ الانتهاء يجب أن يكون في المستقبل' }, { status: 400 })
    if (expiresAt.getTime() > Date.now() + 30 * 24 * 60 * 60 * 1000) {
      return NextResponse.json({ error: 'تاريخ الانتهاء أبعد من الحد الأقصى (٣٠ يوماً)' }, { status: 400 })
    }

    const { invite, token } = await db.$transaction(async tx => {
      if (session) await lockedResearch(tx, thesisId)
      else await tx.$queryRaw`SELECT id FROM "ThesisSubmission" WHERE id = ${thesisId} FOR UPDATE`
      const current = await loadDefenseRoomResearch(tx, thesisId)
      const latest = current?.defenseSessions?.[0]
      if (!current || (latest ? body.sessionId !== latest.id || !managedGuestLinkValid(current, latest, { thesisId, sessionId: latest.id }) ||
          latest.lifecycleRevision !== session?.lifecycleRevision || latest.mode !== session?.mode : !!body.sessionId)) {
        throw new ResearchError('تغيّرت طريقة الاجتماع أو المحاولة؛ حدّث الصفحة قبل إنشاء الدعوة', 409)
      }
      if (current.admissionId && !await tx.admissionApplication.findFirst({ where: { id: current.admissionId, userId: current.userId }, select: { id: true } })) {
        throw new ResearchError('تعارض نطاق التسجيل؛ لا يمكن إصدار دعوة قبل تصحيحه', 409)
      }
      return createDefenseGuestInvite(tx, { thesisId, sessionId: latest?.id ?? null, name, role, expiresAt, createdById: admin.id })
    })
    await audit(admin, 'CREATE_DEFENSE_GUEST_INVITE', 'ThesisSubmission', thesisId, `${name} — ${thesis.title}`)
    const base = (process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/$/, '')
    return NextResponse.json({
      ok: true,
      invite: publicInvite(invite),
      token,
      url: `${base}/defense/guest/${token}`,
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED' || e?.message === 'FORBIDDEN') {
      return NextResponse.json({ error: 'صلاحيات غير كافية' }, { status: 403 })
    }
    if (e instanceof ResearchError) return NextResponse.json({ error: e.message }, { status: e.status })
    console.error('defense invites POST error:', e)
    return NextResponse.json({ error: 'خطأ في إنشاء الدعوة' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const body = await req.json()
    const id = String(body.id || '')
    if (!id) return NextResponse.json({ error: 'معرف الدعوة مطلوب' }, { status: 400 })
    const invite = await db.defenseGuestInvite.findUnique({ where: { id } })
    if (!invite) return NextResponse.json({ error: 'الدعوة غير موجودة' }, { status: 404 })
    if (!invite.revokedAt) {
      await db.$transaction(async tx => {
        // Serialize against managed room access without altering the admission.
        await tx.$queryRaw`SELECT id FROM "ThesisSubmission" WHERE id = ${invite.thesisId} FOR UPDATE`
        await tx.defenseGuestInvite.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date() } })
        if (invite.sessionId) await closeDefenseConnections(tx, invite.sessionId, 'INVITE_REVOKED', { guestInviteId: id })
        await tx.defenseParticipant.deleteMany({ where: { guestInviteId: id } })
      })
    }
    await audit(admin, 'REVOKE_DEFENSE_GUEST_INVITE', 'ThesisSubmission', invite.thesisId, invite.name)
    return NextResponse.json({ ok: true })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED' || e?.message === 'FORBIDDEN') {
      return NextResponse.json({ error: 'صلاحيات غير كافية' }, { status: 403 })
    }
    console.error('defense invites DELETE error:', e)
    return NextResponse.json({ error: 'خطأ في إلغاء الدعوة' }, { status: 500 })
  }
}
