import {bindCampusResultsToClauses,campusClauseReads,type CampusClauseRead,type CampusSourceOperation,type CampusSourceResult} from './campus-clause-source'
import type {CampusBoundScope} from './campus-read-binding'

/** No tool/model choice here. Only server-authorized operations from the
 * request-scoped registry may reach the supplied official read handler. A
 * reader failure remains local, never a fall back to a larger account/card. */
export async function executeCampusClauseReads<T>(
  clauses:readonly CampusClauseRead[],
  allowedTools:ReadonlySet<string>,
  verifiedScope:(token:string)=>CampusBoundScope|undefined,
  read:(operation:CampusSourceOperation,scope:CampusBoundScope)=>Promise<Omit<CampusSourceResult<T>,'operation'>>,
){
  const operations=campusClauseReads(clauses,allowedTools)
  async function run(operation:CampusSourceOperation):Promise<CampusSourceResult<T>> {
    const scope=verifiedScope(operation.scope)
    if(!scope)return {operation,outcome:'denied',facts:[]}
    try{
      const result=await read(operation,scope)
      if(!result||!Array.isArray(result.facts)||
        !(['answer','empty','denied','unavailable','clarify','confirmation_required'] as const).includes(result.outcome)||
        (result.outcome==='answer'&&!result.facts.length))return {operation,outcome:'unavailable',facts:[]}
      // The result key is assigned here, not by reader/model output.
      return {operation,outcome:result.outcome,facts:result.facts}
    }catch{
      return {operation,outcome:'unavailable',facts:[]}
    }
  }
  const results:CampusSourceResult<T>[]=[]
  // Bound concurrency independently of the number of positive clauses.
  for(let i=0;i<operations.length;i+=3)
    results.push(...await Promise.all(operations.slice(i,i+3).map(run)))
  return bindCampusResultsToClauses(clauses,results,allowedTools)
}
