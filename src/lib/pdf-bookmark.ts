import {readPdfBytes} from './campus-lecture-pdf'
import {readingMark} from './reading-mark'
import {saveWork} from './private-study-work'

// Cache only page counts, never documents or permission decisions. Callers
// verify the current reader and edition before every save.
const counts=new Map<string,number>()
export async function savePdfPosition(userId:string,scope:string,body:unknown,edition:string,
  open:()=>Promise<{stream:ReadableStream<Uint8Array>}|null|undefined>) {
  const data=body as {scope?:unknown;value?:unknown}|null
  const mark=typeof data?.value==='string'?readingMark(data.value):null
  if(data?.scope!==scope||!mark)return saveWork(userId,scope,body,()=>false)
  let count=counts.get(edition)
  if(!count){
    const file=await open()
    if(!file)throw Error('PDF unavailable')
    const bytes=await readPdfBytes(new Response(file.stream,{headers:{'Content-Type':'application/pdf'}}))
    const {PDFDocument}=await import('pdf-lib')
    count=(await PDFDocument.load(bytes,{updateMetadata:false})).getPageCount()
    if(counts.size>=128)counts.delete(counts.keys().next().value!)
    counts.set(edition,count)
  }
  return saveWork(userId,scope,body,()=>mark.page<=count)
}
