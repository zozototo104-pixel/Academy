import {randomUUID,createHash} from 'node:crypto'

/** Server-only snapshot of the session and programme records already
 * verified by readCampusContext. Never add it to CampusContext's wire
 * response or the provider's prompt. */
export type CampusReadBinding=Readonly<{
  actorId:string|null
  actorEmailDigest?:string
  role:string
  enrolled:readonly Readonly<{programId:string;enrollmentId:string}>[]
  admissions:readonly Readonly<{programId:string|null;admissionId:string}>[]
  certificates?:readonly Readonly<{programId:string|null;certificateId:string}>[]
  supervisorRosterDigest?:string
  supervisorPrograms?:readonly {id:string;title:string}[]
  publicProgramIds:readonly string[]
}>
type CampusScopeChoice={kind:'account'}|{kind:'programme';programId:string}|{kind:'public';programId?:string}
export type CampusBoundScope=Readonly<{
  kind:CampusScopeChoice['kind']
  actorId:string|null
  actorEmailDigest?:string
  role:string
  programId?:string
  enrollmentIds:readonly string[]
  enrollmentPairs?:readonly Readonly<{enrollmentId:string;programId:string}>[]
  admissionIds:readonly string[]
  certificateIds?:readonly string[]
  supervisorRosterDigest?:string
}>

/** A token is meaningful only inside the request registry that minted it.
 * The program selector can only narrow already verified programme records.
 * Reader-specific authorization is still mandatory: a scope is not a
 * capability to any tool. */
export function createCampusReadRegistry(binding:CampusReadBinding,options?:{deadlineMs?:number;now?:()=>number}){
  const requestId=randomUUID()
  const now=options?.now??Date.now
  const started=now()
  const deadline=Math.min(started+60_000,options?.deadlineMs??Infinity)
  let disposed=false
  // Snapshot once; a later context mutation may not add authority to this request.
  const verifiedBinding=structuredClone(binding)
  const scopes=new Map<string,CampusBoundScope>()
  const keys=new Map<string,string>()
  function dispose(){
    disposed=true
    scopes.clear();keys.clear()
  }
  function active(){
    if(disposed||now()>=deadline){dispose();return false}
    return true
  }
  function scope(choice:CampusScopeChoice):string|undefined {
    if(!active())return undefined
    const {actorId,role,actorEmailDigest}=verifiedBinding
    const programId=choice.kind==='account'?undefined:choice.programId
    if(choice.kind!=='public'&&(!actorId||['GUEST','UNVERIFIED','DISABLED'].includes(role)))return undefined
    if(choice.kind==='programme'&&role!=='STUDENT'&&!(role==='SUPERVISOR'&&verifiedBinding.supervisorRosterDigest&&verifiedBinding.supervisorPrograms?.some(p=>p.id===programId)))return undefined
    if(choice.kind==='public'&&programId!==undefined&&!verifiedBinding.publicProgramIds.includes(programId))return undefined
    const enrollmentIds=choice.kind==='programme'||choice.kind==='account'
      ? [...new Set(verifiedBinding.enrolled.filter(row=>choice.kind==='account'||row.programId===programId).map(row=>row.enrollmentId))].sort()
      : []
    const enrollmentPairs=choice.kind!=='public'&&role==='STUDENT'
      ? Object.freeze([...new Map(verifiedBinding.enrolled.filter(row=>choice.kind==='account'||row.programId===programId)
          .map(row=>[JSON.stringify([row.enrollmentId,row.programId]),Object.freeze({enrollmentId:row.enrollmentId,programId:row.programId})] as const)).values()]
          .sort((a,b)=>a.enrollmentId.localeCompare(b.enrollmentId)||a.programId.localeCompare(b.programId)))
      : undefined
    const admissionIds=choice.kind==='programme'||choice.kind==='account'
      ? [...new Set(verifiedBinding.admissions.filter(row=>choice.kind==='account'||row.programId===programId).map(row=>row.admissionId))].sort()
      : []
    const certificateIds=verifiedBinding.certificates!==undefined&&choice.kind!=='public'
      ? [...new Set(verifiedBinding.certificates.filter(row=>choice.kind==='account'||row.programId===programId).map(row=>row.certificateId))].sort()
      : undefined
    if(choice.kind==='programme'&&(!programId||role==='STUDENT'&&(!enrollmentIds.length&&!admissionIds.length&&!certificateIds?.length)))return undefined
    const descriptor={kind:choice.kind,actorId,role,...(actorEmailDigest?{actorEmailDigest}:{}),...(role==='SUPERVISOR'&&verifiedBinding.supervisorRosterDigest?{supervisorRosterDigest:verifiedBinding.supervisorRosterDigest}:{}),...(programId?{programId}:{}),
      enrollmentIds:Object.freeze(enrollmentIds),...(enrollmentPairs?{enrollmentPairs}:{}),admissionIds:Object.freeze(admissionIds),...(certificateIds?{certificateIds:Object.freeze(certificateIds)}:{})}
    const key=JSON.stringify(descriptor)
    const existing=keys.get(key)
    if(existing)return existing
    const token=requestId+':'+(scopes.size+1)
    keys.set(key,token);scopes.set(token,Object.freeze(descriptor))
    return token
  }
  return {scope,verified:(token:string)=>active()?scopes.get(token):undefined,dispose}
}

export function campusActorEmailDigest(email:string){
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex')
}
/** Re-validate the current session before a private reader. A snapshot
 * only narrows authority; a changed user, role, or verified-student
 * status cannot read under the old binding. Reader-specific record
 * predicates must still execute against the current database. */
export function campusBoundActorMatches(scope:CampusBoundScope,user:{
  id:string;role:string;status:string;email:string;emailVerifiedAt?:Date|string|null
}|null):boolean{
  if(scope.kind==='public')return true
  if(!user||user.id!==scope.actorId||user.status!=='ACTIVE'||user.role!==scope.role||
    scope.actorEmailDigest&&scope.actorEmailDigest!==campusActorEmailDigest(user.email))return false
  if(scope.role==='STUDENT')return !!user.emailVerifiedAt&&!!user.email.trim()
  if(scope.role==='VISITOR')return !!user.emailVerifiedAt
  return scope.role==='ADMIN'||scope.role==='SUPERVISOR'
}

export function campusSupervisorRosterDigest(pairs:readonly {userId:string;programId:string}[]):string{
  return createHash('sha256').update(JSON.stringify([...new Set(pairs.map(p=>JSON.stringify([p.userId,p.programId])))].sort())).digest('hex')
}
