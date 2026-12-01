import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { defenseGuestInviteProblem, findInviteByToken, legacyDefenseAdmissionMatches } from '@/lib/defense-invites'
import { loadDefenseRoomResearch, managedGuestLinkValid } from '@/lib/managed-defense-room'

// تحقق علني من رابط دعوة مناقش خارجي — الرابط نفسه هو الاعتماد.
// الدعوة غير الصالحة لا تكشف أي تفاصيل عن المناقشة.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await params
    // The invite and meeting destination must be read from the same snapshot.
    return await db.$transaction(async tx => {
    const invite = await findInviteByToken(tx, token)
    const problem = defenseGuestInviteProblem(invite)
    if (problem) {
      return NextResponse.json({ status: problem }, { status: problem === 'NOT_FOUND' ? 404 : 410 })
    }
    const scope = await loadDefenseRoomResearch(tx, invite.thesisId)
    const session = scope?.defenseSessions?.[0]
    if (!scope || (session ? !managedGuestLinkValid(scope, session, invite) : !!invite.sessionId || !await legacyDefenseAdmissionMatches(scope, tx))) {
      return NextResponse.json({ status: 'REVOKED' }, { status: 410, headers: { 'Cache-Control': 'no-store' } })
    }
    const thesis = await tx.thesisSubmission.findUnique({
      where: { id: invite.thesisId },
      select: {
        id: true,
        title: true,
        abstract: true,
        defenseDate: true,
        committee: true,
        agentMember: true,
        defenseStatus: true,
        defenseMeetingUrl: true,
        user: { select: { name: true } },
      },
    })
    if (!thesis) return NextResponse.json({ status: 'NOT_FOUND' }, { status: 404 })
    // رابط الاجتماع لا يُكشف إلا داخل نافذة المناقشة: يفتح قبل الموعد
    // بـ15 دقيقة (اتفاقية نوافذ الانضمام في المنصة) ويُغلق بعد الموعد
    // بـ3 ساعات. خارج النافذة تبقى البيانات التعريفية (العنوان والملخص
    // واللجنة والموعد) ظاهرة والرابط مخفيًا، وبلا موعد محدد يبقى
    // الرابط مخفيًا دائمًا.
    const defenseAt = thesis.defenseDate ? new Date(thesis.defenseDate).getTime() : NaN
    const nowMs = Date.now()
    const meetingUrlOpen = Number.isFinite(defenseAt) && nowMs >= defenseAt - 15 * 60_000 && nowMs <= defenseAt + 3 * 60 * 60_000
    return NextResponse.json({
      status: 'VALID',
      inviteeName: invite.name,
      role: invite.role,
      expiresAt: invite.expiresAt,
      thesis: {
        id: thesis.id,
        sessionId: session?.id ?? null,
        title: thesis.title,
        abstract: thesis.abstract,
        defenseDate: thesis.defenseDate,
        committee: thesis.committee,
        agentMember: thesis.agentMember,
        defenseStatus: thesis.defenseStatus,
        defenseMeetingUrl: meetingUrlOpen ? thesis.defenseMeetingUrl : null,
      },
      studentName: thesis.user?.name || 'الطالب',
    }, { headers: { 'Cache-Control': 'no-store' } })
    }, { isolationLevel: 'RepeatableRead' })
  } catch (e) {
    console.error('defense guest validate error:', e)
    return NextResponse.json({ status: 'ERROR' }, { status: 500 })
  }
}
