/**
 * Framing contract for one multi-clause composition request. The server
 * owns every index and protected fact slot. This boundary cannot select a
 * reader, authorize an action, or restore a protected value.
 */
export type CampusClauseSlots={index:number;allowed:readonly string[];required:readonly string[]}
export type CampusClausePhrasingResult=
  | {index:number;outcome:'answer';maskedText:string}
  | {index:number;outcome:'unavailable';reason:'missing'|'duplicate'|'missing_slot'|'duplicate_slot'|'invalid_prose'|'boundary'}

const TOKEN=/\{\{F[1-9]\d*\}\}/g
const NONCE=/^[A-Za-z0-9]{8,32}$/

export function campusClauseFrame(nonce:string,index:number,closing=false):string {
  if(!NONCE.test(nonce)||!Number.isInteger(index)||index<1||index>12)throw Error('INVALID_CAMPUS_CLAUSE_FRAME')
  return '[['+(closing?'/':'')+'C'+nonce+':'+index+']]'
}

/** Framed paragraphs must be fully bounded, ordered, and self-contained.
 * A malformed boundary, unknown/moved slot, unknown marker, or reversed
 * order invalidates the model text in its entirety. Entirely missing or
 * repeated *closed* frames and a bad value/prose in a known frame are
 * local failures only after every boundary and slot owner is verified.
 * The caller supplies the existing numeric/private-prose/unsafe checker
 * and restores slots only for returned answer results. */
export function verifyCampusClausePhrasing(
  raw:string,nonce:string,specs:readonly CampusClauseSlots[],
  validateProse:(maskedText:string,spec:CampusClauseSlots)=>boolean,
):CampusClausePhrasingResult[]{
  const ordered=[...specs].sort((a,b)=>a.index-b.index)
  const failed=():CampusClausePhrasingResult[]=>ordered.map(spec=>({index:spec.index,outcome:'unavailable',reason:'boundary'}))
  if(!NONCE.test(nonce)||ordered.length>12||ordered.some(spec=>
    !Number.isInteger(spec.index)||spec.index<1||spec.index>12))return failed()
  const byIndex=new Map(ordered.map(spec=>[spec.index,spec]))
  if(byIndex.size!==ordered.length)return failed()
  const owners=new Map<string,number>()
  for(const spec of ordered){
    if(new Set(spec.allowed).size!==spec.allowed.length||new Set(spec.required).size!==spec.required.length||
      spec.required.some(token=>!spec.allowed.includes(token)))return failed()
    for(const token of spec.allowed){
      if(!/^\{\{F[1-9]\d*\}\}$/.test(token)||owners.has(token))return failed()
      owners.set(token,spec.index)
    }
  }
  const tag=/^\[\[(\/?)(C[A-Za-z0-9]{8,32}):([1-9]\d?)\]\]$/
  const frames=new Map<number,string[]>()
  let active:number|null=null,lastIndex=0,body:string[]=[]
  for(const line of raw.split(/\r?\n/)){
    const trimmed=line.trim()
    const marker=tag.exec(trimmed)
    if(marker){
      const index=Number(marker[3]),closing=marker[1]==='/'
      if(marker[2]!=='C'+nonce||!byIndex.has(index))return failed()
      if(closing){
        if(active!==index)return failed()
        const content=body.join('\n').trim()
        // Check every frame, even a duplicate that will not be displayed.
        const slots=[...content.matchAll(TOKEN)].map(m=>m[0])
        const prose=content.replace(TOKEN,'')
        if(slots.some(slot=>owners.get(slot)!==index)||prose.includes('{{')||prose.includes('}}'))return failed()
        frames.set(index,[...(frames.get(index)??[]),content])
        active=null;body=[]
      }else{
        if(active!==null||index<lastIndex)return failed()
        active=index;lastIndex=index
      }
      continue
    }
    if(trimmed.includes('[[')||trimmed.includes(']]'))return failed()
    if(active===null){if(trimmed)return failed()}
    else body.push(line)
  }
  if(active!==null)return failed()
  try{return ordered.map(spec=>{
    const found=frames.get(spec.index)??[]
    if(found.length!==1||!found[0])return {index:spec.index,outcome:'unavailable',reason:found.length>1?'duplicate':'missing'}
    const content=found[0]
    const slots=[...content.matchAll(TOKEN)].map(m=>m[0])
    if(new Set(slots).size!==slots.length)return {index:spec.index,outcome:'unavailable',reason:'duplicate_slot'}
    if(spec.required.some(slot=>!slots.includes(slot)))return {index:spec.index,outcome:'unavailable',reason:'missing_slot'}
    if(!validateProse(content,spec))return {index:spec.index,outcome:'unavailable',reason:'invalid_prose'}
    return {index:spec.index,outcome:'answer',maskedText:content}
  })}catch{
    // The security/meaning checker itself failed; no generated part has
    // independently established its safety in that run.
    return failed()
  }
}

// JSON.parse accepts last-wins duplicate keys; forbid them on the wire.
// Read strings as complete JSON tokens so quoted prose cannot become a key.
function uniqueJsonKeys(text:string):boolean{
  const stack:(Set<string>|null)[]=[]
  for(let i=0;i<text.length;i++){
    const ch=text[i]
    if(ch==='{'||ch==='['){stack.push(ch==='{'?new Set():null);continue}
    if(ch==='}'||ch===']'){stack.pop();continue}
    if(ch!=='"')continue
    const start=i
    while(++i<text.length){
      if(text[i]==='\\'){i++;continue}
      if(text[i]==='"')break
    }
    let next=i+1
    while(/\s/.test(text[next]??''))next++
    if(text[next]!==':')continue
    const keys=stack.at(-1)
    if(!keys)return false
    const key=JSON.parse(text.slice(start,i+1)) as string
    if(keys.has(key))return false
    keys.add(key)
  }
  return true
}

/** The provider may return a structured document rather than reproduce
 * transport framing. Convert only the closed, validated wire shape to
 * the same existing owner/boundary/slot validator. No facts are restored
 * here and malformed or cross-clause data cannot become an answer. */
export function verifyCampusClauseDocument(
  raw:string,nonce:string,specs:readonly CampusClauseSlots[],
  validateProse:(maskedText:string,spec:CampusClauseSlots)=>boolean,
):CampusClausePhrasingResult[]{
  const failed=():CampusClausePhrasingResult[]=>[...specs].sort((a,b)=>a.index-b.index)
    .map(spec=>({index:spec.index,outcome:'unavailable',reason:'boundary'}))
  const text=raw.trim()
  // A valid legacy framed reply is still subject to the very same strict
  // verifier; do not attempt to salvage malformed provider text.
  if(text.startsWith('[['))return verifyCampusClausePhrasing(text,nonce,specs,validateProse)
  if(text.length>24_000)return failed()
  try{
    const parsed:unknown=JSON.parse(text)
    if(!uniqueJsonKeys(text))return failed()
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||
      Object.keys(parsed).length!==2||!('nonce' in parsed)||parsed.nonce!==nonce||!('parts' in parsed)||!Array.isArray(parsed.parts)||
      parsed.parts.length>24)return failed()
    const frames:string[]=[]
    for(const entry of parsed.parts){
      if(!entry||typeof entry!=='object'||Array.isArray(entry)||Object.keys(entry).length!==2||
        !Number.isInteger(entry.index)||typeof entry.text!=='string'||
        !specs.some(spec=>spec.index===entry.index)||entry.text.length>1600||
        /\[\[|\]\]/.test(entry.text))return failed()
      frames.push(campusClauseFrame(nonce,entry.index),entry.text,campusClauseFrame(nonce,entry.index,true))
    }
    return verifyCampusClausePhrasing(frames.join('\n'),nonce,specs,validateProse)
  }catch{return failed()}
}
