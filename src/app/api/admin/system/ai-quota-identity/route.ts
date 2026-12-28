import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { requireAdmin } from '@/lib/auth'
import { db } from '@/lib/db'
import { AI_QUOTA_IDENTITY_SETTING, quotaRegistryRevision, validateQuotaRegistry } from '@/lib/ai-quota-identity'
import { textAiQuotaIdentitySnapshot } from '@/lib/text-ai'

const headers = {'Cache-Control':'no-store, private'}
const error = (status: number, message: string) => NextResponse.json({error:message}, {status,headers})
export async function GET() {
  try { await requireAdmin(); return NextResponse.json(await textAiQuotaIdentitySnapshot(),{headers}) }
  catch (e) { return e instanceof Error && e.message==='UNAUTHORIZED' ? error(401,'صلاحيات الإدارة مطلوبة') : error(503,'تعذّر قراءة تعريف الحصص.') }
}
export async function PUT(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const body = await req.json().catch(()=>null)
    if (!body || typeof body.revision!=='string' || !/^[0-9a-f]{64}$/.test(body.revision)) return error(400,'حدّث قائمة الحصص أولًا.')
    const snapshot = await textAiQuotaIdentitySnapshot()
    if (snapshot.revision!==body.revision) return error(409,'تغيّر تعريف الحصص. حدّث القائمة قبل الحفظ.')
    let registry
    try { registry=validateQuotaRegistry(body.registry,snapshot.credentials) } catch { return error(400,'تعريف الحصص غير صالح، أو تغيّر مفتاح أو نطاق تابع له.') }
    // An existing group may change label/members, but its identity and scope
    // cannot be reused for a different account type or provider.
    for (const g of registry.groups) {
      const previous = snapshot.registry.groups.find(old=>old.id===g.id)
      if (previous && (previous.scope!==g.scope || previous.provider!==g.provider || previous.model!==g.model || !previous.credentialIds.some(id=>g.credentialIds.includes(id)))) return error(400,'أنشئ مجموعة جديدة بدل إعادة استخدام هوية نطاق مختلف.')
      // A new group always receives a server-generated identity; a deleted
      // group's ID cannot be resurrected to inherit its stale cooldown.
      if (!previous) g.id = randomUUID()
    }
    // Check active key bindings again immediately before CAS. If a key
    // rotates concurrently after this check, its HMAC identity changes and
    // the old membership cannot apply to it; response is re-read below.
    const fresh=await textAiQuotaIdentitySnapshot()
    if (fresh.revision!==body.revision || JSON.stringify(fresh.credentials.map(c=>c.id).sort())!==JSON.stringify(snapshot.credentials.map(c=>c.id).sort())) return error(409,'تغيّرت مفاتيح المزوّد أو تعريف الحصص. حدّث القائمة أولًا.')
    const raw=JSON.stringify(registry)
    const saved=await db.$transaction(async tx=>{
      const previous=await tx.setting.findUnique({where:{key:AI_QUOTA_IDENTITY_SETTING}})
      if (quotaRegistryRevision(previous?.value||'')!==body.revision) return false
      if (previous) {
        if ((await tx.setting.updateMany({where:{key:AI_QUOTA_IDENTITY_SETTING,value:previous.value},data:{value:raw}})).count!==1) return false
      } else {
        // Atomic insert if absent; never overwrite a concurrent administrator.
        const count=await tx.$executeRaw`INSERT INTO "Setting" ("key","value","updatedAt") VALUES (${AI_QUOTA_IDENTITY_SETTING},${raw},NOW()) ON CONFLICT ("key") DO NOTHING`
        if(count!==1)return false
      }
      // Audit only internal group IDs, scope and number of members, never keys or digests.
      const summarize=(groups:typeof registry.groups)=>groups.map(g=>({id:g.id,provider:g.provider,scope:g.scope,members:g.credentialIds.length,limits:g.limits||{}}))
      await tx.auditLog.create({data:{actorId:admin.id,actorName:admin.name,action:'AI_QUOTA_IDENTITY_UPDATED',entity:'Setting',entityId:AI_QUOTA_IDENTITY_SETTING,details:JSON.stringify({before:summarize(snapshot.registry.groups),after:summarize(registry.groups)})}})
      return true
    })
    if(!saved) return error(409,'تغيّر تعريف الحصص. حدّث القائمة قبل الحفظ.')
    const result=await textAiQuotaIdentitySnapshot()
    if (result.revision!==quotaRegistryRevision(raw) || JSON.stringify(result.credentials.map(c=>c.id).sort())!==JSON.stringify(fresh.credentials.map(c=>c.id).sort())) return error(409,'تمت محاولة الحفظ لكن تغيّرت القائمة أثناء ذلك؛ حدّثها للتحقق من الحالة الفعلية.')
    return NextResponse.json(result,{headers})
  } catch (e) { return e instanceof Error && e.message==='UNAUTHORIZED' ? error(401,'صلاحيات الإدارة مطلوبة') : error(503,'تعذّر حفظ تعريف الحصص. حدّث القائمة للتحقق.') }
}
