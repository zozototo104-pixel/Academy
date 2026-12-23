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

/** One parameter contract for the JSON transcript and its PDF: either no
 * selector (account-wide), programId, enrollmentId, or both (which the
 * owner-scoped enrollment query must then satisfy together). Any other,
 * duplicated, empty or malformed parameter is invalid — a selector the
 * endpoint does not honour must never be silently ignored, because the
 * caller would receive a wider record than the one it asked for. */
export type TranscriptScope =
  | {kind:'account'}
  | {kind:'program';programId:string}
  | {kind:'enrollment';enrollmentId:string}
  | {kind:'program-enrollment';programId:string;enrollmentId:string}
  | {kind:'invalid'}

export function parseTranscriptScope(
  params?:Pick<URLSearchParams,'getAll'|'keys'>,
):TranscriptScope {
  if(!params)return {kind:'account'}
  for(const key of params.keys())
    if(key!=='programId'&&key!=='enrollmentId')return {kind:'invalid'}
  const program=parseOptionalRecordScope(params,'programId')
  const enrollment=parseOptionalRecordScope(params,'enrollmentId')
  if(program.kind==='invalid'||enrollment.kind==='invalid')return {kind:'invalid'}
  if(program.kind==='record'&&enrollment.kind==='record')
    return {kind:'program-enrollment',programId:program.id,enrollmentId:enrollment.id}
  if(program.kind==='record')return {kind:'program',programId:program.id}
  if(enrollment.kind==='record')return {kind:'enrollment',enrollmentId:enrollment.id}
  return {kind:'account'}
}
