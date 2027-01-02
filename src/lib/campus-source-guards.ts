import type {CampusClauseRead,CampusSourceOperation} from './campus-clause-source'
export type CampusSourceBlock={outcome:'denied'|'unavailable';reason:string}
export type CampusSourceGuard=()=>Promise<CampusSourceBlock|undefined>
export function registerCampusSourceGuard(positions:Map<number,CampusSourceGuard[]>,clauses:readonly CampusClauseRead[],operation:CampusSourceOperation,guard:CampusSourceGuard){
  const key=JSON.stringify(operation)
  for(const clause of clauses)if(clause.operations.some(op=>JSON.stringify(op)===key))
    positions.set(clause.index,[...(positions.get(clause.index)??[]),guard])
}
/** Each phase rechecks shared authority once, not once per clause.
 * An independent unavailable source never erases sibling facts. */
export async function blockedCampusSourcePositions(positions:ReadonlyMap<number,readonly CampusSourceGuard[]>,requireTime?:()=>void){
  const done=new Map<CampusSourceGuard,Promise<CampusSourceBlock|undefined>>()
  const blocked=new Map<number,CampusSourceBlock>()
  for(const [index,guards] of positions){
    for(const guard of guards){
      requireTime?.()
      const checked=done.get(guard)??guard().catch(()=>({outcome:'unavailable' as const,reason:'تعذّر التحقق من المصدر الرسمي الآن.'}))
      done.set(guard,checked)
      const failure=await checked
      if(failure){blocked.set(index,failure);break}
    }
  }
  return blocked
}
