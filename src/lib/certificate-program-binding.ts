import {db} from '@/lib/db'

export type CertificateProgramBindingInput={
  userId?:string|null;admissionId?:string|null;enrollmentId?:string|null;serial?:string|null;legacy?:boolean|null
}
export type CertificateProgramBinding={
  ok:boolean;userId:string|null;programId:string|null;enrollmentId:string|null;admissionId:string|null
}

/** A certificate's immutable links identify one account and programme.
 * Historic imports can have no links, but a contradictory link is never
 * evidence of ownership. Programme display names are not identifiers. */
export async function resolveCertificateProgramBinding(cert:CertificateProgramBindingInput,options:{allowSerialFallback?:boolean}={}):Promise<CertificateProgramBinding>{
  const denied:CertificateProgramBinding={ok:false,userId:null,programId:null,enrollmentId:null,admissionId:null}
  const [admission,explicitEnrollment]=await Promise.all([
    cert.admissionId?db.admissionApplication.findUnique({where:{id:cert.admissionId},select:{userId:true,programId:true}}):null,
    cert.enrollmentId?db.enrollment.findUnique({where:{id:cert.enrollmentId},select:{id:true,userId:true,programId:true,admissionId:true}}):null,
  ])
  if(cert.admissionId&&!admission||cert.enrollmentId&&!explicitEnrollment)return denied
  let enrollment=explicitEnrollment
  // For unlinked non-legacy certificates only, a unique saved certificate
  // number is stronger evidence than a title/name guess. Never select an
  // arbitrary first row when the historical number is ambiguous.
  if(options.allowSerialFallback!==false&&!enrollment&&!admission?.programId&&!cert.legacy&&cert.serial){
    const matches=await db.enrollment.findMany({
      where:{certificateNo:cert.serial,...(cert.userId?{userId:cert.userId}:{})},
      select:{id:true,userId:true,programId:true,admissionId:true},take:2,
    })
    if(matches.length>1)return denied
    enrollment=matches[0]??null
  }
  const owners=new Set([cert.userId,admission?.userId,enrollment?.userId].filter((id):id is string=>!!id))
  const programs=new Set([admission?.programId,enrollment?.programId].filter((id):id is string=>!!id))
  if(owners.size>1||programs.size>1||cert.admissionId&&enrollment?.admissionId&&cert.admissionId!==enrollment.admissionId)return denied
  return {ok:true,userId:[...owners][0]??null,programId:[...programs][0]??null,enrollmentId:cert.enrollmentId??enrollment?.id??null,admissionId:cert.admissionId??null}
}
