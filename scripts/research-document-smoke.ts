import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { createCanvas } from '@napi-rs/canvas'

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const PAGES = 12
const scanned = new Set([2, 9, 12])
const marker = (page: number) => 'AACTRESEARCH' + String(9200 + page)
const arabic = 'بلغ عدد المشاركين في الدراسة'
const value = (page: number) => 6300 + page
const normalize = (s: string) => s.normalize('NFKC').replace(/[٠-٩۰-۹]/g, c => String('٠١٢٣٤٥٦٧٨٩'.includes(c) ? '٠١٢٣٤٥٦٧٨٩'.indexOf(c) : '۰۱۲۳۴۵۶۷۸۹'.indexOf(c))).replace(/\s+/g, '')
async function makePdf() {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (let n = 1; n <= PAGES; n++) {
    const page = doc.addPage([612, 792])
    if (scanned.has(n)) {
      const canvas = createCanvas(1200, 1550)
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 1200, 1550)
      ctx.fillStyle = 'black'; ctx.font = '42px "DejaVu Sans"'; ctx.textAlign = 'center'
      ctx.fillText(marker(n), 600, 140)
      ctx.fillText(arabic, 600, 245)
      ctx.fillText('نتائج اختبار اصطناعي لأغراض التحقق فقط', 600, 330)
      ctx.strokeStyle = 'black'; ctx.lineWidth = 3
      ctx.strokeRect(150, 400, 900, 220); ctx.beginPath(); ctx.moveTo(600,400); ctx.lineTo(600,620); ctx.moveTo(150,510); ctx.lineTo(1050,510); ctx.stroke()
      ctx.fillText('العينة', 825, 475); ctx.fillText('العدد', 375, 475)
      ctx.fillText('المجموعة أ', 825, 585); ctx.fillText(String(value(n)), 375, 585)
      const image = await doc.embedPng(canvas.toBuffer('image/png'))
      page.drawImage(image, { x: 0, y: 0, width: 612, height: 792 })
    } else {
      page.drawText(marker(n), { x: 45, y: 735, font, size: 18 })
      for (let line = 0; line < 12; line++) {
        page.drawText('Synthetic research, source page ' + n + ': measured sample ' + value(n) + '. No real participants.', { x: 45, y: 690-line*22, font, size: 10 })
      }
    }
  }
  return Buffer.from(await doc.save())
}
function makeDocx() {
  // The minimal Office Open XML package is generated, not mocked.
  const python = [
    'import io, sys, zipfile',
    'buf=io.BytesIO()',
    'with zipfile.ZipFile(buf,"w",zipfile.ZIP_DEFLATED) as z:',
    ' z.writestr("[Content_Types].xml", """<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>""")',
    ' z.writestr("_rels/.rels", """<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>""")',
    ' p=lambda t: "<w:p><w:r><w:t>"+t+"</w:t></w:r></w:p>"',
    ' row=lambda a,b: "<w:tr><w:tc>"+p(a)+"</w:tc><w:tc>"+p(b)+"</w:tc></w:tr>"',
    ' z.writestr("word/document.xml", "<w:document xmlns:w=\\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\\"><w:body>"+p("بحث اصطناعي لقياس نتائج الدراسة العربية")*8+"<w:tbl>"+row("العينة","العدد")+row("المجموعة ب","7419")+"</w:tbl>"+p("AACTDOCX7419 نهاية البحث")+"</w:body></w:document>")',
    'sys.stdout.buffer.write(buf.getvalue())',
  ].join('\n')
  return execFileSync('python3', ['-c', python], { maxBuffer: 4*1024*1024 })
}
async function nativeSmoke() {
  const { extractNumberedPdfPages } = await import('@/lib/book-reader')
  const { extractDocumentText } = await import('@/lib/document-extract')
  const pdf = await makePdf()
  const docx = makeDocx()
  const pages = await extractNumberedPdfPages(pdf, Array.from({length:PAGES}, (_,i)=>i+1), true)
  assert.equal(pages.length, PAGES)
  for (const page of pages) {
    assert.equal(page.readError, undefined, 'native reader failed at page ' + page.page)
    if (scanned.has(page.page)) assert.ok(!normalize(page.text).includes(marker(page.page)), 'scanned page unexpectedly has a text layer')
    else assert.ok(normalize(page.text).includes(marker(page.page)), 'native source marker missing on page ' + page.page)
  }
  const result = await extractDocumentText(docx, DOCX, 'synthetic.docx')
  assert.equal(result.readable, true)
  assert.ok(normalize(result.text).includes(normalize('المجموعة ب')))
  assert.ok(result.text.includes('7419') && result.text.includes('AACTDOCX7419'))
  console.log('PASS: actual native PDF reader, mixed image pages, Arabic DOCX and table values')
  return { pdf, docx }
}

function assertIsolatedLiveEnvironment() {
  if (process.env.ACADEMY_RESEARCH_LIVE_SMOKE !== '1') throw Error('Explicit ACADEMY_RESEARCH_LIVE_SMOKE=1 required')
  const url = new URL(process.env.DATABASE_URL || '')
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/academy_research_provider_smoke' || process.env.NODE_ENV === 'production') throw Error('Use only a fresh local academy_research_provider_smoke database')
  if (process.env.DIRECT_URL && process.env.DIRECT_URL !== process.env.DATABASE_URL) throw Error('DIRECT_URL must match the isolated database')
  if (Object.keys(process.env).some(key => /^AACT_S3_|^SMTP_|^RESEND_API_KEY$/.test(key) && process.env[key])) throw Error('External storage and mail configuration prohibited')
}
const prefix = 'synthetic-research-smoke'
async function prepare() {
  assertIsolatedLiveEnvironment()
  const { db } = await import('@/lib/db')
  const { storeFileBuffer } = await import('@/lib/storage')
  try {
    assert.equal(await db.user.count(), 0, 'must start with a fresh disposable database')
    assert.equal(await db.thesisSubmission.count(), 0)
    assert.equal(await db.aiUsageLog.count(), 0, 'Fresh provider usage ledger required')
    const { pdf, docx } = await nativeSmoke()
    for (const [suffix, bytes, mime] of [['pdf',pdf,'application/pdf'],['docx',docx,DOCX]] as const) {
      const id = prefix + '-' + suffix
      const user = await db.user.create({ data: { id, name: 'طالب اصطناعي', email: id + '@aact.test', password: 'not-a-login', role: 'STUDENT' } })
      const file = await storeFileBuffer({ buffer: bytes, fileName: 'synthetic.' + suffix, mimeType: mime, namespace: 'thesis/' + prefix })
      assert.equal(file.provider, 'local', 'only private local synthetic files are permitted')
      await db.thesisSubmission.create({ data: { id, userId: user.id, title: 'بحث اصطناعي للتحقق من معالجة الملفات', abstract: 'Synthetic fixture only',
        status: 'SUBMITTED', fileVersion: 1, fileName: 'synthetic.'+suffix, fileMime: mime, fileSize: bytes.length,
        fileStorageKey: file.key, fileStorageProvider: file.provider, fileUrl: file.url, extractionStatus: 'UPLOADED' } })
    }
    console.log('Prepared synthetic fixtures; exit process before --resume. No notifications dispatched.')
  } finally { await db.$disconnect() }
}
// Run the real first processing batch in a separate process. A successful
// prepare alone proves nothing about restarting an in-progress extraction.
async function checkpoint() {
  assertIsolatedLiveEnvironment()
  const { db } = await import('@/lib/db')
  const { processThesisStep } = await import('@/lib/thesis-processor')
  try {
    const ids = ['pdf','docx'].map(ext=>prefix+'-'+ext)
    assert.equal(await db.user.count(),2)
    assert.equal(await db.user.count({where:{id:{in:ids},email:{endsWith:'@aact.test'}}}),2)
    assert.equal(await db.thesisSubmission.count(),2)
    const id=prefix+'-pdf'
    const before=await db.thesisSubmission.findUniqueOrThrow({where:{id}})
    assert.equal(before.userId,id)
    assert.equal(before.fileVersion,1)
    assert.equal(before.fileStorageProvider,'local')
    assert.ok(before.fileStorageKey?.startsWith('thesis/'+prefix+'/'))
    assert.equal(before.extractionStatus,'UPLOADED','start with a freshly prepared synthetic PDF')
    assert.equal(await db.thesisChunk.count({where:{thesisId:id}}),0)
    await processThesisStep(id,false,undefined,1)
    const after=await db.thesisSubmission.findUniqueOrThrow({where:{id},include:{chunks:true}})
    const coverage=after.extractionCoverage as {cursor?:number;fileVersion?:number;reportGeneration?:string}|null
    assert.equal(after.extractionStatus,'EXTRACTING')
    assert.equal(after.extractionTotalPages,PAGES)
    assert.equal(coverage?.fileVersion,1)
    assert.equal(coverage?.cursor,4,'first batch must leave a persisted, incomplete checkpoint')
    assert.ok(coverage?.reportGeneration)
    assert.equal(after.extractionLockToken,null)
    assert.ok(after.chunks.some(c=>c.pageStart===1 && normalize(c.text).includes(marker(1))))
    assert.equal(await db.thesisAnalysisAttempt.count({where:{thesisId:id,fileVersion:1,state:'COMPLETED'}}),1)
    console.log('PASS: first PDF batch persisted; exit process before --resume')
  } finally { await db.$disconnect() }
}
async function resume() {
  assertIsolatedLiveEnvironment()
  const { db } = await import('@/lib/db')
  const { processThesisStep } = await import('@/lib/thesis-processor')
  const { thesisScientificReportSchema } = await import('@/lib/thesis-scientific-report')
  try {
    const ids = ['pdf','docx'].map(ext=>prefix+'-'+ext)
    assert.equal(await db.user.count(), 2)
    assert.equal(await db.user.count({where:{id:{in:ids},email:{endsWith:'@aact.test'}}}),2)
    assert.equal(await db.thesisSubmission.count(),2)
    const initialPdf=await db.thesisSubmission.findUniqueOrThrow({where:{id:prefix+'-pdf'},include:{chunks:true}})
    const initialCoverage=initialPdf.extractionCoverage as {cursor?:number;fileVersion?:number;reportGeneration?:string}|null
    assert.equal(initialCoverage?.fileVersion,1)
    assert.ok((initialCoverage?.cursor??0)>=4 && initialCoverage?.reportGeneration,'run --checkpoint in a separate process before --resume')
    assert.ok(initialPdf.chunks.some(c=>c.pageStart===1 && normalize(c.text).includes(marker(1))))
    const checkpointChunks=new Map(initialPdf.chunks.map(c=>[c.id,c.text]))
    const until = Date.now()+20*60_000
    for (const id of ids) {
      let steps=0
      while (steps++ < 120 && Date.now()<until) {
        const before=await db.thesisSubmission.findUniqueOrThrow({where:{id}})
        assert.equal(before.userId,id); assert.equal(before.fileVersion,1)
        assert.equal(before.fileStorageProvider,'local')
        assert.ok(before.fileStorageKey?.startsWith('thesis/'+prefix+'/'))
        if (before.extractionStatus==='READY') break
        if (before.extractionStatus==='FAILED') throw Error('Provider or source failure; inspect coverage and correct staging configuration before retry')
        await processThesisStep(id,false,undefined,1)
      }
      const row=await db.thesisSubmission.findUniqueOrThrow({where:{id},include:{chunks:{orderBy:{index:'asc'}}}})
      assert.equal(row.extractionStatus,'READY','real provider pipeline did not finish')
      const digest=row.digest as { scientificReport?: unknown } | null
      const report=thesisScientificReportSchema.parse(digest?.scientificReport)
      assert.equal(report.fileVersion,1)
      assert.equal(report.sourceCoverage.complete,true)
      assert.equal(report.sourceCoverage.read,report.sourceCoverage.total)
      assert.deepEqual(report.sourceCoverage.missingPages,[])
      const byIndex=new Map(row.chunks.map(c=>[c.index,c]))
      const coveredIndexes=report.groups.flatMap(group => row.chunks.filter(c => c.index >= group.from && c.index <= group.to).map(c => c.index))
      assert.deepEqual(coveredIndexes,row.chunks.map(c=>c.index),'scientific groups must cover every source chunk once in order')
      assert.ok(row.chunks.every(chunk=>chunk.status==='ANALYZED' && chunk.summary?.trim()),'every source chunk must have a completed summary')
      let evidenceCount=0
      for (const group of report.groups) {
        const findings=[group.executiveSummary,group.methodologySuitability,group.literatureEvaluation,group.resultsAlignment,group.titleConsistency,group.citationQuality,group.readiness,...group.strengths,...group.weaknesses]
        for(const finding of findings) for(const evidence of finding.evidence) {
          const chunk=byIndex.get(evidence.chunkIndex)
          assert.ok(chunk && normalize(chunk.text).includes(normalize(evidence.quote)),'report quote not grounded')
          assert.equal(evidence.pageStart,chunk.pageStart,'evidence start page must match the stored source')
          assert.equal(evidence.pageEnd,chunk.pageEnd,'evidence end page must match the stored source')
          evidenceCount++
        }
      }
      assert.ok(evidenceCount>0,'no verifiable source evidence')
      if(id.endsWith('-pdf')) {
        assert.equal(report.sourceCoverage.total,PAGES)
        const finalCoverage=row.extractionCoverage as {reportGeneration?:string}|null
        assert.equal(finalCoverage?.reportGeneration,initialCoverage?.reportGeneration,'resume must preserve the report generation')
        const finalChunks=new Map(row.chunks.map(c=>[c.id,c.text]))
        for(const [chunkId,source] of checkpointChunks) assert.equal(finalChunks.get(chunkId),source,'persisted source chunk was lost or replaced')
        assert.ok(await db.thesisAnalysisAttempt.count({where:{thesisId:id,fileVersion:1,state:'COMPLETED'}})>1)
        for(let page=1;page<=PAGES;page++) {
          const text=normalize(row.chunks.filter(c=>c.pageStart===page).map(c=>c.text).join(' '))
          assert.ok(text.includes(marker(page)),'source marker missing at page '+page)
          if(scanned.has(page)) {
            assert.ok(text.includes(normalize('العينة')),'Arabic OCR table label missing at page '+page)
            assert.ok(text.includes(String(value(page))),'OCR numeric table value missing at page '+page)
          }
        }
      } else {
        const text=normalize(row.chunks.map(c=>c.text).join(' '))
        assert.ok(text.includes('AACTDOCX7419') && text.includes(normalize('المجموعة ب')))
      }
      console.log('PASS: '+id+'; complete report, verified source quotes='+evidenceCount)
    }
    // The real router records successful calls with actual provider/model.
    // Require these records instead of trusting a requested configuration.
    const calls=await db.aiUsageLog.findMany({where:{taskType:{in:['VISION','THESIS_CHUNK_SUMMARY','THESIS_DIGEST']}},select:{provider:true,model:true,taskType:true}})
    for(const task of ['VISION','THESIS_CHUNK_SUMMARY','THESIS_DIGEST']) {
      const observed=calls.filter(call=>call.taskType===task)
      assert.ok(observed.length>0 && observed.every(call=>call.provider && call.provider!=='UNKNOWN' && call.model && call.model!=='unknown'),'Actual provider evidence missing for '+task)
      const models=[...new Set(observed.map(call=>call.provider+':'+call.model))]
      console.log('Verified provider task '+task+': '+models.join(', ')+'; successful calls='+observed.length)
    }
    console.log('PASS: real-provider synthetic research pipeline, server-only resumable processing')
  } finally { await db.$disconnect() }
}

async function main() {
  const mode=process.argv[2]
  if(mode==='--prepare') return prepare()
  if(mode==='--checkpoint') return checkpoint()
  if(mode==='--resume') return resume()
  if(mode) throw Error('Unknown mode')
  await nativeSmoke()
}
main().catch(error=>{ console.error('Research smoke failed:', error instanceof Error ? error.message : 'unknown error'); process.exitCode=1 })
