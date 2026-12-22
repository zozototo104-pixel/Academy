import {replyCounters, type ReplyTiming} from './campus-metrics-view'
import {db} from './db'
export const prefix='CAMPUS_DESK_'
export const month=()=>new Date().toISOString().slice(0,7)
export type Profile={voiceGender?:"male"|"female";name:string; tint:string; pitch:number; voice:boolean; ai:boolean; instructions:string; faq:{q:string;a:string}[]}
export async function deskProfile(id:string):Promise<Profile|undefined>{
  const item=await db.setting.findUnique({where:{key:prefix+id}})
  if(item?.value) return JSON.parse(item.value)
}
// One numeric counter per month, office and event. No prompts, IDs or addresses.
export async function countCampus(desk:string,event:string,timing?:ReplyTiming){
  if(timing && (event==='ai'||event==='records')){
    // Count the response and its duration in the same statement. Use a
    // fixed key order for concurrent updates to the same office.
    const prefix='CAMPUS_TOTAL_'+month()+'_'+desk+'_'
    const amounts=JSON.stringify({[event]:1,...replyCounters(timing)})
    await db.$executeRaw`INSERT INTO "Setting" ("key","value","updatedAt")
      SELECT ${prefix} || item.key, item.value, NOW()
      FROM jsonb_each_text(${amounts}::jsonb) AS item ORDER BY item.key
      ON CONFLICT ("key") DO UPDATE SET "value"=(("Setting"."value"::bigint+EXCLUDED."value"::bigint)::text),"updatedAt"=NOW()`
    return
  }
  const key='CAMPUS_TOTAL_'+month()+'_'+desk+'_'+event
  await db.$executeRaw`INSERT INTO "Setting" ("key","value","updatedAt") VALUES (${key},'1',NOW())
    ON CONFLICT ("key") DO UPDATE SET "value"=(("Setting"."value"::bigint+1)::text),"updatedAt"=NOW()`
}
