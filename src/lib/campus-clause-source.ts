/** Server-only source provenance. The selector identifies a current verified
 * scope and is never supplied to the model; it must not be inferred from an
 * answer's value, domain label, or the employee's desk. */
export type CampusSourceOperation = Readonly<{tool:string;scope:string;ordinal?:number;target?:string}>
export type CampusClauseRead = Readonly<{
  index:number
  state:'resolved'|'clarify'|'excluded'
  operations:readonly CampusSourceOperation[]
}>
export type CampusSourceOutcome='answer'|'empty'|'denied'|'unavailable'|'clarify'|'confirmation_required'
/** One result for an exact operation; multiple legitimate facts (e.g.
 * a list of invoices) belong to that single reader result. Two results
 * for the same operation are an ambiguous duplicate, not a merged read. */
export type CampusSourceResult<T> = Readonly<{
  operation:CampusSourceOperation
  outcome:CampusSourceOutcome
  facts:readonly T[]
}>
const key=(op:CampusSourceOperation)=>JSON.stringify([op.tool,op.scope,op.ordinal??null,op.target??null])
function assertOperation(op:CampusSourceOperation,allowedTools:ReadonlySet<string>){
  // NaN/Infinity must never be stringified into the same key as no ordinal.
  if(!allowedTools.has(op.tool)||typeof op.scope!=='string'||!op.scope.trim()||
    (op.ordinal!==undefined&&(!Number.isInteger(op.ordinal)||op.ordinal<1))||
    (op.target!==undefined&&(typeof op.target!=='string'||!op.target.trim()||op.target.length>128)))
    throw Error('INVALID_CAMPUS_SOURCE_OPERATION')
}
function assertClausePlan(clauses:readonly CampusClauseRead[],allowedTools:ReadonlySet<string>){
  const seen=new Set<number>()
  for(const clause of clauses){
    if(!Number.isInteger(clause.index)||clause.index<1||clause.index>12||seen.has(clause.index))
      throw Error('INVALID_CAMPUS_CLAUSE_INDEX')
    seen.add(clause.index)
    if(clause.state!=='resolved')continue
    for(const op of clause.operations)assertOperation(op,allowedTools)
  }
}

/** Deduplicate only exact operation+scope+target, never just the tool name.
 * The same read can support multiple requested clauses; each one gets its
 * own result copies for separately assigned masked slots. */
export function campusClauseReads(clauses:readonly CampusClauseRead[],allowedTools:ReadonlySet<string>):CampusSourceOperation[]{
  assertClausePlan(clauses,allowedTools)
  const unique=new Map<string,CampusSourceOperation>()
  for(const clause of clauses){
    if(clause.state!=='resolved')continue
    for(const operation of clause.operations)unique.set(key(operation),operation)
  }
  return [...unique.values()]
}
export function bindCampusResultsToClauses<T>(
  clauses:readonly CampusClauseRead[],
  results:readonly CampusSourceResult<T>[],
  allowedTools:ReadonlySet<string>,
):{index:number;state:CampusClauseRead['state'];results:CampusSourceResult<T>[];missing:CampusSourceOperation[]}[]{
  const byOperation=new Map<string,CampusSourceResult<T>>()
  const requested=new Set(campusClauseReads(clauses,allowedTools).map(key))
  for(const result of results){
    assertOperation(result.operation,allowedTools)
    const k=key(result.operation)
    if(!requested.has(k))continue
    if(byOperation.has(k))throw Error('DUPLICATE_CAMPUS_SOURCE_RESULT')
    if(!(['answer','empty','denied','unavailable','clarify','confirmation_required'] as const).includes(result.outcome)||
      !Array.isArray(result.facts)||(result.outcome==='answer'&&!result.facts.length))
      throw Error('INVALID_CAMPUS_SOURCE_RESULT')
    byOperation.set(k,result)
  }
  return [...clauses].sort((a,b)=>a.index-b.index).map(clause=>{
    if(clause.state!=='resolved')return {index:clause.index,state:clause.state,results:[],missing:[]}
    const operations=[...new Map(clause.operations.map(op=>[key(op),op])).values()]
    if(!operations.length)return {index:clause.index,state:'clarify',results:[],missing:[]}
    return {
      index:clause.index,state:clause.state,
      results:operations.flatMap(operation=>{
        const result=byOperation.get(key(operation))
        return result?[structuredClone(result)]:[]
      }),
      missing:operations.filter(operation=>!byOperation.has(key(operation))),
    }
  })
}
