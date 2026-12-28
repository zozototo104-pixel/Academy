// Reuse the existing authorized automatic refresh cron. No model calls or
// quota changes here: only bound, replay-safe recovery of local leases.
import type { PrismaClient } from '@prisma/client'
import { createPostgresQuotaLeaseStore, createQuotaLeaseService } from './ai-quota-lease'
const CURSOR='AI_QUOTA_MAINTENANCE_V1:cursor'
const PREFIX='AI_QUOTA_LEASE_V1:'
function parse(raw:string) {
  try {const o=JSON.parse(raw);const clean=(v:unknown)=>typeof v==='string'&&/^AI_QUOTA_LEASE_V1:[0-9a-f]{64}$/.test(v)?v:null;return {active:clean(o.active),terminal:clean(o.terminal)}} catch{return {active:null,terminal:null}}
}
export async function runQuotaLeaseMaintenance(client:Pick<PrismaClient,'$transaction'|'$queryRaw'|'$executeRaw'|'setting'>) {
  const row=await client.setting.findUnique({where:{key:CURSOR},select:{value:true}})
  if(!row&&!await client.setting.findFirst({where:{key:{startsWith:PREFIX}},select:{key:true}}))return {scanned:0,recovered:0,pruned:0,malformed:0}
  const current=parse(row?.value||''),svc=createQuotaLeaseService(createPostgresQuotaLeaseStore(client))
  const now=Date.now(),deadline=now+4000
  const active=await svc.recoverExpiredPage(now,current.active,100,deadline)
  // Only advance a cursor after its page completes; both maintenance
  // operations are idempotent and safe to repeat after lost ACK.
  const terminal=Date.now()<deadline?await svc.pruneTerminalPage(now,current.terminal,100,deadline):{scanned:0,processed:0,malformed:0,nextCursor:current.terminal}
  const value=JSON.stringify({active:active.nextCursor,terminal:terminal.nextCursor})
  if(row)await client.setting.updateMany({where:{key:CURSOR,value:row.value},data:{value}})
  else await client.$executeRaw`INSERT INTO "Setting" ("key","value","updatedAt") VALUES (${CURSOR},${value},NOW()) ON CONFLICT ("key") DO NOTHING`
  return {scanned:active.scanned+terminal.scanned,recovered:active.processed,pruned:terminal.processed,malformed:active.malformed+terminal.malformed}
}
