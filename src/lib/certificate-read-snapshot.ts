import {db} from '@/lib/db'
import type {Certificate} from '@prisma/client'
import {resolveCertificateProgramBinding, type CertificateProgramBinding} from './certificate-program-binding'

const identityFields={
 id:true,serial:true,legacySerial:true,qrToken:true,type:true,legacy:true,
 holderName:true,holderNameEn:true,program:true,programEn:true,grade:true,gradeEn:true,country:true,
 issuedAt:true,valid:true,revokedAt:true,revokedReason:true,userId:true,enrollmentId:true,admissionId:true,agentId:true,
 stampedFileKey:true,qrPosition:true,
} as const
type Snapshot=Partial<Certificate> & {id:string}
async function readSnapshot(id:string){
 return db.certificate.findUnique({where:{id},select:identityFields})
}
export async function captureCertificateBinding(cert:Snapshot):Promise<CertificateProgramBinding|null>{
 return cert.type==='PROGRAM_COMPLETION'?resolveCertificateProgramBinding(cert,{allowSerialFallback:false}):null
}
function sameCertificate(cert:Snapshot,latest:Awaited<ReturnType<typeof readSnapshot>>){
 if(!latest)return false
 return (Object.keys(identityFields) as Array<keyof typeof identityFields>).every(key=>
  !Object.prototype.hasOwnProperty.call(cert,key)||JSON.stringify(cert[key])===JSON.stringify(latest[key]))
}
export async function certificateSnapshotCurrent(cert:Snapshot,binding:CertificateProgramBinding|null){
 const latest=await readSnapshot(cert.id)
 if(!latest||!sameCertificate(cert,latest))return false
 if(!binding)return true
 const current=await captureCertificateBinding(latest)
 if(JSON.stringify(binding)!==JSON.stringify(current))return false
 // Binding queries can themselves wait; reject changes during that lookup.
 return sameCertificate(cert,await readSnapshot(cert.id))
}
