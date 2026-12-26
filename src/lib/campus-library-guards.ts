import type {CampusBoundScope} from './campus-read-binding'
import type {CampusClauseRead,CampusSourceOperation} from './campus-clause-source'

export type CampusLibraryGuard={scope:CampusBoundScope;entitled:boolean}
export type CampusLibraryBlock={outcome:'denied'|'unavailable';reason:string}
/** One read may appear in many ordered clauses, and one clause may have
 * multiple reads. Keep all edges; a later weaker guard must not replace one. */
export function registerCampusLibraryGuard(positions:Map<number,CampusLibraryGuard[]>,clauses:readonly CampusClauseRead[],
  operation:CampusSourceOperation,guard:CampusLibraryGuard){
  const key=JSON.stringify(operation)
  for(const clause of clauses){
    if(clause.operations.some(item=>JSON.stringify(item)===key))
      positions.set(clause.index,[...(positions.get(clause.index)??[]),guard])
  }
}
export async function blockedCampusLibraryPositions(positions:ReadonlyMap<number,readonly CampusLibraryGuard[]>,
  verify:(guard:CampusLibraryGuard)=>Promise<CampusLibraryBlock|undefined>){
  const blocked=new Map<number,CampusLibraryBlock>()
  for(const [index,guards] of positions){
    for(const guard of guards){
      const failure=await verify(guard)
      if(failure){blocked.set(index,failure);break}
    }
  }
  return blocked
}
