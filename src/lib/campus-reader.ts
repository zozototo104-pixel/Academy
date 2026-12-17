export function excerpts(pages:{page:number;text:string}[],query:string){
  const normalize=(s:string)=>s.normalize("NFKC").replace(/[أإآ]/g,"ا").replace(/[ً-ْـ]/g,"").replace(/ة/g,"ه").toLowerCase()
  const words=[...new Set(normalize(query).match(/[\p{L}\p{N}]{2,}/gu))].filter(w=>!["كيف","ما","هو","هي","هل","عن","من","في","متي","ماذا","اشرح","اين","هذا","علي","التي"].includes(w)).slice(0,10)
  if(!words.length)return []
  return pages.flatMap(({page,text})=> (text.match(/[\s\S]{1,420}/g)||[]).map(part=>{
    const n=normalize(part)
    return {page,text:part,score:words.filter(w=>n.includes(w)).length}
  })).filter(r=>r.score>0).sort((a,b)=>b.score-a.score).slice(0,4)
}
