import {db} from '@/lib/db'
import {createHash} from 'node:crypto'

export const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
export const cutoff=()=>new Date(Date.now()-35000)
export const validTab=(s:unknown):s is string=>typeof s==='string'&&/^[a-z0-9-]{16,64}$/i.test(s)
export function seatChoice(request:unknown,occupied:number[],current:number|null){
  if(request!==undefined){
    if(typeof request!=='number'||!Number.isInteger(request)||request<1||request>250||occupied.includes(request))return null
    return request
  }
  if(current)return current
  const taken=new Set(occupied)
  for(let i=1;i<=250;i++)if(!taken.has(i))return i
  return null
}

type Pulse={social?:string;actor:string;room:string;tab:string;role:string;place:string;signal:string;zoom?:boolean;seat?:unknown;seated:boolean}
export async function pulse(input:Pulse){
  const {actor,room,tab,role,place,signal,seated}=input
  // Expiration is enforced on reads even if no more clients visit the room.
  if(Math.random()<.05) await db.campusPresence.deleteMany({where:{updatedAt:{lt:cutoff()}}})
  for(let tries=0;tries<4;tries++){
    try{
      return await db.$transaction(async tx=>{
        let seat:number|null=null
        if(seated){
          await tx.campusPresence.deleteMany({where:{room,updatedAt:{lt:cutoff()}}})
          const rows=await tx.campusPresence.findMany({where:{room,seat:{not:null}},select:{actor:true,seat:true}})
          seat=seatChoice(input.seat,rows.filter(r=>r.actor!==actor).map(r=>r.seat!),rows.find(r=>r.actor===actor)?.seat??null)
          if(!seat&&input.seat!==undefined)return false
        }
        const data={social:input.social??null,room,tab,place,role,signal,seat,zoom:input.zoom===true,updatedAt:new Date()}
        await tx.campusPresence.upsert({where:{actor},create:{actor,...data},update:data})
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
