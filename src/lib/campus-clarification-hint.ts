import {createHmac,timingSafeEqual} from 'node:crypto'
import type {CampusNeutralTurn} from './campus-dialogue-context'
import type {CampusQualitativeClarification} from './campus-shared-understanding'

// Context-only receipt: no identity, record IDs, question or response text
// in the token. Binding is signed associated data, never payload content.
const TTL_MS=5*60*1000
const MAX_TOKEN=1024
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export type CampusClarificationScope={conversationId:unknown;actorId:string|null;role:string;desk:string;programId?:string;reviewedTurn?:CampusNeutralTurn}
const secret=()=>process.env.AUTH_SECRET?.trim()||process.env.NEXTAUTH_SECRET?.trim()||process.env.AACT_UPLOAD_TOKEN_SECRET?.trim()||''
function binding(scope:CampusClarificationScope){
  if(typeof scope.conversationId!=='string'||!uuid.test(scope.conversationId))return null
  // Only the matching pair supplied by the client can be reused. Never
  // put free text in the receipt or change the binding of typed options.
  const turn=scope.reviewedTurn
  return JSON.stringify([scope.conversationId,scope.actorId,scope.role,scope.desk,scope.programId??null,
    ...(turn?[turn.question,turn.answer]:[])])
}
function signature(key:string,bound:string,payload:string){
  return createHmac('sha256',key).update('campus-clarification-hint-v1\0'+bound+'\0'+payload).digest('base64url')
}
export function issueCampusClarificationHint(scope:CampusClarificationScope,descriptor:CampusQualitativeClarification|'reviewed',now=Date.now()){
  const key=secret(),bound=binding(scope)
  if(!key||!bound||!Number.isSafeInteger(now))return undefined
  const payload=Buffer.from(JSON.stringify({v:1,until:now+TTL_MS,descriptor})).toString('base64url')
  const token=payload+'.'+signature(key,bound,payload)
  return token.length<=MAX_TOKEN?token:undefined
}
// Only the current route or its selector may interpret the result. A valid
// receipt is still not a read capability or an authoritative record reference.
export function verifyCampusClarificationHint(scope:CampusClarificationScope,token:unknown,now=Date.now()):unknown|undefined{
  const key=secret(),bound=binding(scope)
  if(!key||!bound||typeof token!=='string'||token.length>MAX_TOKEN||
    !Number.isSafeInteger(now)||!/^[-_A-Za-z0-9]+\.[-_A-Za-z0-9]+$/.test(token))return undefined
  const [payload,sig]=token.split('.'),expected=signature(key,bound,payload)
  if(sig.length!==expected.length||!timingSafeEqual(Buffer.from(sig),Buffer.from(expected)))return undefined
  try{
    const decoded=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'))
    if(!decoded||typeof decoded!=='object'||Array.isArray(decoded)||
      Object.keys(decoded).sort().join(',')!=='descriptor,until,v'||decoded.v!==1||
      !Number.isSafeInteger(decoded.until)||decoded.until<=now||decoded.until>now+TTL_MS)return undefined
    return decoded.descriptor
  }catch{return undefined}
}
