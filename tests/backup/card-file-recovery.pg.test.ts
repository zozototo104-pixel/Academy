import {afterAll,expect,mock,test} from 'bun:test'
import {createHash} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'
import {PDFDocument,StandardFonts} from 'pdf-lib'
const sourceUrl=process.env.ACADEMY_CARD_RECOVERY_SOURCE_URL
const targetUrl=process.env.ACADEMY_CARD_RECOVERY_TARGET_URL

if(!sourceUrl&&!targetUrl){
  test.skip('card recovery requires two disposable loopback PostgreSQL databases',()=>{})
}else{
  function isolated(name:string,raw?:string){
    const url=new URL(raw??'')
    if(url.hostname!=='127.0.0.1'||url.pathname!=='/'+name)throw new Error('Disposable loopback database required')
    return new PrismaClient({datasourceUrl:url.toString()})
  }
  const source=isolated('academy_card_source_ci',sourceUrl), target=isolated('academy_card_target_ci',targetUrl)
  let selected=source
  const admin={id:'qa-recovery-admin',name:'Synthetic admin',email:'qa-recovery-admin@example.test',role:'ADMIN'}
  const owner={id:'qa-recovery-owner',name:'Synthetic owner',email:'qa-recovery-owner@example.test',role:'STUDENT'}
  const certId='qa-recovery-card', appId='qa-recovery-application'
  const active=new Proxy({} as PrismaClient,{get(_proxy,prop){
    const val=Reflect.get(selected,prop,selected)
    return typeof val==='function'?val.bind(selected):val
  }})
  mock.module('@/lib/db',()=>({db:active}))
  mock.module('@/lib/auth',()=>({requireAdmin:async()=>admin,getCurrentUser:async()=>owner}))
  mock.module('@/lib/notify',()=>({audit:async()=>{}}))
  const {createDatabaseBackup,inspectStoredDatabaseBackup,restoreStoredDatabaseBackup}=await import('../../src/lib/backups')
  const {storeFileBufferAtKey}=await import('../../src/lib/storage')
  const {readLegacyCertificateStoredFile}=await import('../../src/lib/legacy-certificate-files')
  const {POST:replace}=await import('../../src/app/api/admin/certificates/[certificateId]/consultant-card/route')
  const {GET:download}=await import('../../src/app/api/agent-portal/consultant-card/route')
  afterAll(async()=>{await source.$disconnect();await target.$disconnect()})
  const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
  async function testPDF(text:string){
    const pdf=await PDFDocument.create()
    const font=await pdf.embedFont(StandardFonts.Helvetica)
    pdf.addPage().drawText(text,{x:54,y:60,size:18,font})
    return Buffer.from(await pdf.save())
  }
  const request=()=>new NextRequest('http://localhost/api/agent-portal/consultant-card?certificateId='+certId+'&download=1')
  async function save(bytes:Buffer,name:string,expected:string|null){
    const form=new FormData()
    form.set('expectedCardFileKey',expected??'')
    form.set('file',new File([new Uint8Array(bytes)],name,{type:'application/pdf'}))
    const res=await replace(new NextRequest('http://localhost/api/admin/certificates/'+certId+'/consultant-card',{method:'POST',body:form}),{params:Promise.resolve({certificateId:certId})})
    expect(res.status).toBe(200)
    return (await res.json()).certificate.consultantCardFileKey as string
  }
  async function downloadDigest(){
    const response=await download(request())
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/pdf')
    return digest(Buffer.from(await response.arrayBuffer()))
  }
  test('encrypted database restore needs the matching card object to return the original exact PDF',async()=>{
    for(const key of ['AACT_S3_ENDPOINT','AACT_S3_BUCKET','AACT_S3_ACCESS_KEY_ID','AACT_S3_SECRET_ACCESS_KEY']){
      if(process.env[key])throw new Error('Only local object storage is allowed for this contract')
    }
    const cwd=process.cwd()
    const localStorage=await mkdtemp(join(tmpdir(),'academy-card-recovery-'))
    try{
      process.chdir(localStorage)
      // Never export even a named test source unless both databases are fresh.
      expect(await source.user.count()).toBe(0)
      expect(await target.user.count()).toBe(0)
      await source.user.createMany({data:[admin,owner].map(a=>({...a,password:'synthetic-not-a-credential'}))})
      await source.agentApplication.create({data:{id:appId,userId:owner.id,kind:'ACCREDITATION',accreditationType:'CONSULTANT',orgName:'Synthetic',repName:'Synthetic owner',email:owner.email,phone:'0000',country:'QA',status:'APPROVED'}})
      await source.certificate.create({data:{id:certId,agentId:appId,userId:owner.id,type:'ACCREDITATION',holderName:owner.name,serial:'QA-RECOVERY-SERIAL',qrToken:'qa-recovery-qr',program:'Synthetic certification'}})
      const original=await testPDF('Synthetic original card'), replacement=await testPDF('Synthetic replacement card')
      expect(digest(original)).not.toBe(digest(replacement))
      const originalKey=await save(original,'original.pdf',null)
      expect(await downloadDigest()).toBe(digest(original))
      const objectSnapshot=await readLegacyCertificateStoredFile(originalKey,'application/pdf')
      expect(digest(objectSnapshot!.buffer)).toBe(digest(original))
      const snapshot=await createDatabaseBackup('manual-admin')
      expect(snapshot.storage.provider).toBe('local')
      const inspect=await inspectStoredDatabaseBackup(snapshot.storage)
      expect(inspect.integrity.valid).toBe(true)

      const newKey=await save(replacement,'replacement.pdf',originalKey)
      expect(newKey).not.toBe(originalKey)
      expect(await downloadDigest()).toBe(digest(replacement))
      expect(await readLegacyCertificateStoredFile(originalKey,'application/pdf')).toBeNull()
      expect(await source.auditLog.count({where:{entityId:certId,action:'UPLOAD_CONSULTANT_CARD'}})).toBe(2)

      selected=target
      const restored=await restoreStoredDatabaseBackup({...snapshot.storage,confirm:'RESTORE'})
      expect(restored.ok).toBe(true)
      expect(await target.certificate.findUnique({where:{id:certId}})).toMatchObject({valid:true,serial:'QA-RECOVERY-SERIAL',qrToken:'qa-recovery-qr',consultantCardFileKey:originalKey})
      expect(await target.auditLog.count({where:{entityId:certId,action:'UPLOAD_CONSULTANT_CARD'}})).toBe(1)
      expect((await download(request())).status).toBe(404)
      const recoveredObject=await storeFileBufferAtKey({key:originalKey,fileName:'original.pdf',mimeType:'application/pdf',buffer:objectSnapshot!.buffer})
      expect(recoveredObject.provider).toBe('local')
      expect(await downloadDigest()).toBe(digest(original))
      expect(await target.certificate.findUnique({where:{id:certId}})).toMatchObject({serial:'QA-RECOVERY-SERIAL',qrToken:'qa-recovery-qr'})
    }finally{
      process.chdir(cwd)
      await rm(localStorage,{recursive:true,force:true})
    }
  })
}
