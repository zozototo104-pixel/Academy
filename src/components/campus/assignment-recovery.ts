import type {SavedWork} from '@/lib/private-study-work'

// The storage key also binds owner, programme, assignment and submission edition.
export function assignmentRecovery(raw:string|null,server?:SavedWork,legacy?:string|null){
  const saved=server?.value??""
  if(raw!==null){
    try{
      const local=JSON.parse(raw)
      if(typeof local?.text!=="string"||local.text.length>12000||
         local.scope!==(server?.scope??null)||local.text===saved)return {text:saved}
      if(local.base===(server?.revision??0))return {text:local.text,restored:true}
      return {text:saved,alternative:local.text}
    }catch{return {text:saved}}
  }
  if(!legacy||legacy===saved||legacy.length>12000)return {text:saved}
  return server?.revision ? {text:saved,alternative:legacy} : {text:legacy,restored:true}
}
