/** Neutral dialogue context is conversation only, never an authorization
 * or record reference. The client can supply any text; the server must
 * still bind every tool from its verified session and current records. */
export type CampusNeutralTurn = { question:string; answer:string }
export function parseCampusNeutralTurns(value:unknown):CampusNeutralTurn[]{
  if(!Array.isArray(value))return []
  return value.slice(-4).flatMap((item:unknown)=>{
    if(!item||typeof item!=='object'||Array.isArray(item))return []
    const turn=item as Record<string,unknown>
    if(Object.keys(turn).some(k=>k!=='question'&&k!=='answer')||typeof turn.question!=='string'||typeof turn.answer!=='string'||
      !turn.question.trim()||!turn.answer.trim()||turn.question.length>500||turn.answer.length>500)return []
    return [{question:turn.question,answer:turn.answer}]
  })
}
