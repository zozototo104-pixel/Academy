/** A record selector never grants access. Only absence means account-wide;
 * the authenticated record reader must independently enforce ownership. */
type OptionalRecordScope =
  | {kind:'account'}
  | {kind:'record';id:string}
  | {kind:'invalid'}

export function parseOptionalRecordScope(params:Pick<URLSearchParams,'getAll'>|undefined,key:string):OptionalRecordScope {
  const ids=params?.getAll(key)??[]
  if(!ids.length)return {kind:'account'}
  if(ids.length!==1||!(/^[a-zA-Z0-9_-]{1,128}$/.test(ids[0])))return {kind:'invalid'}
  return {kind:'record',id:ids[0]}
}
export type OptionalProgramScope =
  | {kind:'account'}
  | {kind:'program';programId:string}
  | {kind:'invalid'}

export function parseOptionalProgramScope(params?:Pick<URLSearchParams,'getAll'>):OptionalProgramScope {
  const scope=parseOptionalRecordScope(params,'programId')
  return scope.kind==='record'?{kind:'program',programId:scope.id}:scope
}
