import {db} from '@/lib/db'

type AgencyCertificate={type?:string|null;agentId?:string|null}
export function hasAgencyApplication(cert:AgencyCertificate){return cert.type==='AGENCY'&&Boolean(cert.agentId)}
// An agency award linked to its official application does not inherit an
// unrelated student/admission account from other optional certificate links.
export async function readAgencyCertificateOwner(cert:AgencyCertificate){
 if(!hasAgencyApplication(cert))return null
 const agent=await db.agentApplication.findUnique({where:{id:cert.agentId!},select:{
   id:true,kind:true,userId:true,email:true,phone:true,orgName:true,repName:true,country:true,territory:true,
   user:{select:{email:true,phone:true}},
 }})
 return agent?.kind==='AGENCY'?agent:null
}
