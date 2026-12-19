import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { db } from './db'

export type SavedWork = { scope:string; revision:number; value:string }

// Callers first authorize the resource through its own platform route.
// Bind the editor to both owner and resource version across account changes.
export function workScope(owner:string, kind:'unit'|'assignment'|'library', id:string, edition:string) {
  return createHash('sha256').update(JSON.stringify([owner,kind,id,edition])).digest('hex')
}

export async function readWork(userId:string,scope:string):Promise<SavedWork> {
  const row=await db.privateStudyWork.findUnique({where:{userId_scope:{userId,scope}},select:{revision:true,value:true,scope:true}})
  return row ?? {scope,revision:0,value:''}
}

export async function saveWork(userId:string,scope:string,body:unknown,valid:(value:string)=>boolean) {
  const {revision,value,scope:expected}=(body??{}) as Partial<SavedWork>
  const conflict=()=>NextResponse.json({error:'تغيّر الحساب أو السجل. انسخ عملك وراجع أحدث نسخة قبل التعديل.'},{status:409})
  if(expected!==scope) return conflict()
  if(typeof revision!=='number'||!Number.isSafeInteger(revision)||revision<0||typeof value!=='string'||!valid(value))
    return NextResponse.json({error:'تعذّر التحقق من بيانات الحفظ.'},{status:400})
  const result=revision===0
    ? await db.privateStudyWork.createMany({data:[{userId,scope,value}],skipDuplicates:true})
    : await db.privateStudyWork.updateMany({where:{userId,scope,revision},data:{value,revision:{increment:1}}})
  if(!result.count){
    const saved=await readWork(userId,scope)
    if(saved.revision!==revision+1 || saved.value!==value)return conflict()
  }
  return NextResponse.json({revision:revision+1},{headers:{'Cache-Control':'private, no-store'}})
}
