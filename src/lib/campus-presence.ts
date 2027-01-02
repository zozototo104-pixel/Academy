import {db} from '@/lib/db'
import {createHash} from 'node:crypto'

export const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
export const cutoff=()=>new Date(Date.now()-35000)
export const validTab=(s:unknown):s is string=>typeof s==='string'&&/^[a-z0-9-]{16,64}$/i.test(s)
export function seatChoice(request:unknown,occupied:number[],current:number|null,preferred?:unknown){
  if(request!==undefined){
    if(typeof request!=='number'||!Number.isInteger(request)||request<1||request>250||occupied.includes(request))return null
    return request
  }
  if(current)return current
  if(typeof preferred==="number"&&Number.isInteger(preferred)&&preferred>=1&&preferred<=250&&!occupied.includes(preferred))return preferred
  const taken=new Set(occupied)
  for(let i=1;i<=250;i++)if(!taken.has(i))return i
  return null
}

type Pulse={receivedAt?:Date;social?:string;actor:string;room:string;tab:string;role:string;place:string;signal:string;zoom?:boolean;seat?:unknown;preferred?:unknown;seated:boolean}
export async function pulse(input:Pulse){
  const {actor,room,tab,role,place,signal,seated}=input
  // Expiration is enforced on reads even if no more clients visit the room.
  if(Math.random()<.05) await db.campusPresence.deleteMany({where:{updatedAt:{lt:cutoff()}}})
  for(let tries=0;tries<4;tries++){
    try{
      return await db.$transaction(async tx=>{
        // A pulse that arrived earlier but commits later must not restore the
        // old seat over a newer choice (receivedAt is stamped at request start).
        if(input.receivedAt){
          const prior=await tx.campusPresence.findUnique({where:{actor},select:{updatedAt:true}})
          if(prior&&prior.updatedAt>input.receivedAt)return true
        }
        let seat:number|null=null
        if(seated){
          // Concurrent arrivals can all pick the same first free seat. After a
          // unique/serialization conflict, queue retries per room and re-read
          // occupancy under the transaction lock. Ordinary pulses stay parallel.
          if(tries>0){
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'campus-seat:'+room}::text, 0))`
          }
          await tx.campusPresence.deleteMany({where:{room,updatedAt:{lt:cutoff()}}})
          const rows=await tx.campusPresence.findMany({where:{room,seat:{not:null}},select:{actor:true,seat:true}})
          const occupied=rows.filter(r=>r.actor!==actor).map(r=>r.seat!)
          const current=rows.find(r=>r.actor===actor)?.seat??null
          if(room==='study-hall'){
            // Automatic paging, independent of the lecture seat limit.
            const used=new Set(occupied)
            seat=current||1
            while(used.has(seat))seat++
          }else seat=seatChoice(input.seat,occupied,current,input.preferred)
          if(!seat&&input.seat!==undefined)return false
        }
        const data={social:input.social??null,room,tab,place,role,signal,seat,zoom:input.zoom===true,updatedAt:input.receivedAt??new Date()}
        // A slower activity lookup must not overwrite a later request.
        const where=input.receivedAt?{actor,updatedAt:{lte:input.receivedAt}}:{actor}
        await tx.campusPresence.upsert({where,create:{actor,...data},update:data})
        return true
      })
    }catch(e){
      if(!['P2002','P2034'].includes((e as {code?:string}).code||''))throw e
    }
  }
  return false
}
export async function leave(actor:string,tab:string,room:string){
  return (await db.campusPresence.deleteMany({where:{actor,tab,room}})).count>0
}
export async function occupants(room:string,actor:string){
  const rows=await db.campusPresence.findMany({where:{room,updatedAt:{gte:cutoff()}},orderBy:{seat:'asc'},
    select:{actor:true,seat:true,role:true,signal:true,zoom:true}})
  return rows.map(r=>({seat:r.seat,mine:r.actor===actor,teacher:r.role==='SUPERVISOR'||r.role==='ADMIN',signal:r.signal,zoom:r.zoom}))
}
