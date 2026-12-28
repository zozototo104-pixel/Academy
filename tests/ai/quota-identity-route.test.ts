import { afterAll,beforeEach,expect,mock,test } from 'bun:test'
import { NextRequest } from 'next/server'
import { quotaCredential,quotaRegistryRevision,AI_QUOTA_IDENTITY_SETTING,parseQuotaRegistry,type QuotaGroup } from '../../src/lib/ai-quota-identity'
const credential=quotaCredential('OPENAI','https://api.openai.com/v1','fixture-not-real',1,'fixture-hmac-secret-1234567890')
let allowed=true,raw='',audit:any[]=[],reads=0,rotateOnRead=0,forceConflict=false
const user={id:'fixture-admin',name:'Fixture admin'}
const registry={version:1 as const,groups:[{id:'00000000-0000-4000-8000-000000000001',provider:'OPENAI',scope:'project',label:'fixture',credentialIds:[credential.id],provenance:'declared'} satisfies QuotaGroup]}
const tx={setting:{findUnique:async()=>raw?{value:raw}:null,updateMany:async({where,data}:any)=>{if(forceConflict||where.value!==raw)return {count:0};raw=data.value;return {count:1}}},$executeRaw:async(_strings:TemplateStringsArray,key:string,value:string)=>{if(forceConflict||raw||key!==AI_QUOTA_IDENTITY_SETTING)return 0;raw=value;return 1},auditLog:{create:async({data}:any)=>{audit.push(data);return {}}}}
mock.module('@/lib/auth',()=>({requireAdmin:async()=>{if(!allowed)throw Error('UNAUTHORIZED');return user}}))
mock.module('@/lib/db',()=>({db:{$transaction:async(fn:any)=>fn(tx)}}))
mock.module('@/lib/text-ai',()=>({textAiQuotaIdentitySnapshot:async()=>{reads++;return {credentials:rotateOnRead&&reads>=rotateOnRead?[]:[credential],registry:parseQuotaRegistry(raw),revision:quotaRegistryRevision(raw)}}}))
const route=await import('../../src/app/api/admin/system/ai-quota-identity/route')
const req=(revision=quotaRegistryRevision(raw),payload=registry)=>new NextRequest('http://127.0.0.1/api/admin/system/ai-quota-identity',{method:'PUT',body:JSON.stringify({revision,registry:payload})})
beforeEach(()=>{allowed=true;raw='';audit=[];reads=0;rotateOnRead=0;forceConflict=false})
afterAll(()=>{mock.restore()})
test('only administrator can read or mutate, no reads/audit on rejection',async()=>{allowed=false;expect((await route.GET()).status).toBe(401);expect((await route.PUT(req())).status).toBe(401);expect(reads).toBe(0);expect(audit.length).toBe(0);expect(raw).toBe('')})
test('server creates new group ID; audit hides credential, secret and human label; stale retry conflict',async()=>{const res=await route.PUT(req());expect(res.status).toBe(200);const saved=await res.json();expect(saved.registry.groups[0].id).not.toBe(registry.groups[0].id);expect(saved.registry.groups[0].credentialIds).toEqual([credential.id]);expect(audit.length).toBe(1);expect(JSON.stringify(audit)).not.toContain(credential.id);expect(JSON.stringify(audit)).not.toContain('fixture-not-real');expect((await route.PUT(req(quotaRegistryRevision('')))).status).toBe(409);expect(audit.length).toBe(1)})
test('concurrent insert/update conflict and invalid/rotated membership do not audit',async()=>{forceConflict=true;expect((await route.PUT(req())).status).toBe(409);expect(audit.length).toBe(0);forceConflict=false;rotateOnRead=2;reads=0;expect((await route.PUT(req())).status).toBe(409);expect(raw).toBe('');expect(audit.length).toBe(0)})
test('rotation after commit is reported uncertain rather than presenting stale successful list',async()=>{rotateOnRead=3;const res=await route.PUT(req());expect(res.status).toBe(409);expect(raw).not.toBe('');expect(audit.length).toBe(1)})
