export type Location={x:number;z:number;page:number}
export function chair(seat:number):Location{
  const n=(seat-1)%24
  return {page:Math.floor((seat-1)/24),x:(n%6-2.5)*1.65+(n%6<3?-.48:.48),z:Math.floor(n/6)*1.65-.95}
}
export function adjacent(a:Location,b:Location){
  return a.page===b.page&&Math.hypot(a.x-b.x,a.z-b.z)<=2.15
}
export type Description={type:'offer'|'answer';sdp:string}
export type Clip={src:string;until:number}
export type Exchange={clip?:Clip;id:string;lines:{text:string;at:number}[];voice?:string;description?:Description;channel?:string}
export type Social={key:string;position?:Location;target?:string;link?:string;exchange?:Exchange}
export type Peer={reportProof?:string;name:string;token:string;position?:Location;near:boolean;inviting:boolean}
export type Contact={clip?:Clip;ice?:{urls:string;username:string;credential:string};id:string;initiator:boolean;lines:Exchange['lines'];voice?:string;description?:Description;channel?:string}
