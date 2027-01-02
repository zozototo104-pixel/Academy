import {campusDoor} from '../../lib/campus-door'
import type {CampusContext} from '../../lib/campus-context'

// Per tab, with no student name, meeting link, audio state or join credentials.
const storageKey='campus:lecture-return'
type ReturnSeat={key:string;seat:number;at:number}
type Meeting={id:string;programId:string;open:boolean;returnKey?:string;endsAt:string}

export function readLectureSeat():ReturnSeat|undefined{
  try {
    const item=JSON.parse(sessionStorage.getItem(storageKey) || 'null')
    if(item && /^[a-f0-9]{64}$/.test(item.key) && Number.isInteger(item.seat) && item.seat>=1 && item.seat<=250 &&
        Number.isFinite(item.at) && item.at<=Date.now() && Date.now()-item.at<6*3600000)return item
  }catch{/* Storage is optional. */}
}

export function rememberLectureSeat(key:string,seat:number){
  try{sessionStorage.setItem(storageKey,JSON.stringify({key,seat,at:Date.now()}))}catch{/* private browsing */}
}

export function forgetLectureSeat(key?:string){
  try{if(!key||readLectureSeat()?.key===key)sessionStorage.removeItem(storageKey)}catch{/* private browsing */}
}

// The marker is only a hint. Both calendar and door must still allow this program.
export function returningLecture(key:string,sessions:Meeting[],data:CampusContext){
  if(data.role!=='STUDENT'||!key)return
  const meeting=sessions.find(s=>s.open&&s.returnKey===key&&Date.parse(s.endsAt)>Date.now())
  const program=meeting&&data.programs.find(p=>p.id===meeting.programId)
  if(program && campusDoor('lecture-hall',data,program).access==='enter')return meeting
}
