import {expect,test} from "bun:test"
import {readPdfBytes} from "../../src/lib/campus-lecture-pdf"
import {unitSection,readerPage,readingMark} from "../../src/lib/reading-mark"

test("reader bounds streamed bytes even when storage omits its size",async()=>{
  const pdf=(data:string)=>new Response(data,{headers:{"Content-Type":"application/pdf"}})
  expect(await readPdfBytes(pdf("abc"),3)).toEqual(new Uint8Array([97,98,99]))
  await expect(readPdfBytes(pdf("abcd"),3)).rejects.toThrow(RangeError)
  await expect(readPdfBytes(new Response("<html>"))).rejects.toThrow()
  expect(readingMark('{"page":0,"star":false,"note":""}')).toBeNull()
  expect(readingMark('{"page":2,"star":true,"note":"mine"}')).toEqual({page:2,star:true,note:"mine"})
})

test("book position reuses published library revision, rechecks cohort, account and edition on each access",()=>{
  const result=Bun.spawnSync([process.execPath,"-e",`
    import assert from "node:assert/strict"
    import {mock} from "bun:test"
    import {NextRequest} from "next/server"
    let user="A", released=true, status="ACTIVE", flag=""
    const {PDFDocument}=await import("pdf-lib")
    const pdf=await PDFDocument.create()
    pdf.addPage();pdf.addPage()
    const book={id:"b",programId:"p",fileName:"qa.pdf",data:await pdf.saveAsBase64(),mimeType:"application/pdf"}
    const records=new Map()
    mock.module("@/lib/auth",()=>({getCurrentUser:async()=>({id:user,role:"STUDENT"}),requireUser:async()=>({id:user,role:"STUDENT"})}))
    mock.module("@/lib/db",()=>({db:{
      enrollment:{findUnique:async({where})=>{assert.equal(where.userId_programId.programId,"p");return {status}}},
      book:{findUnique:async()=>book,findFirst:async({where})=>{assert.equal(where.id,"b");assert.ok(where.OR);return released?book:null}},
      setting:{findUnique:async()=>({value:flag})},
      privateStudyWork:{
        findUnique:async({where})=>records.get(where.userId_scope.scope),
        createMany:async({data})=>{
          if(records.has(data[0].scope))return {count:0}
          records.set(data[0].scope,{...data[0],revision:1});return {count:1}
        }
      }
    }}))
    const {edition,hash}=await import("./src/lib/campus-access")
    const {workScope}=await import("./src/lib/private-study-work")
    const {GET,PUT}=await import("./src/app/api/books/[id]/download/route")
    const url="https://example.invalid/api/books/b/download"
    const ctx={params:Promise.resolve({id:"b"})}
    const read=(r="position")=>GET(new NextRequest(url+"?reader="+r),ctx)
    const save=(mark,site="same-origin")=>PUT(new NextRequest(url,{method:"PUT",headers:{"sec-fetch-site":site},body:JSON.stringify(mark)}),ctx)
    flag="read:"+edition(book)
    const mark=await (await read()).json()
    assert.equal(mark.scope,workScope("A","library","book:b",hash("reader:A:b:"+flag)))
    assert.equal((await save({...mark,value:JSON.stringify({page:3,note:"",star:false})})).status,400)
    assert.equal((await (await read()).json()).revision,0)
    mark.value=JSON.stringify({page:2,note:"mine",star:true})
    assert.equal((await save(mark,"cross-site")).status,403)
    assert.equal((await save(mark)).status,200)
    assert.equal((await save(mark)).status,200)
    assert.equal((await (await read()).json()).value,mark.value)
    user="B"
    assert.equal((await (await read()).json()).value,"")
    assert.equal((await save(mark)).status,409)
    assert.equal((await read(mark.scope)).status,409)
    user="A";released=false
    assert.equal((await read()).status,404)
    assert.equal((await save(mark)).status,404)
    released=true;status="PENDING_PAYMENT"
    assert.equal((await read()).status,403)
    status="ACTIVE";book.data="bbb"
    assert.equal((await save(mark)).status,409)
    assert.equal((await (await read()).json()).value,"")
  `])
  if(result.exitCode)throw Error(result.stderr.toString())
})

test("restoring a shortened unit or document stays inside its actual pages",()=>{
  for(const n of ["-1","9","1.5","Infinity"])expect(unitSection(n,2)).toBe(0)
  expect(unitSection("1",2)).toBe(1)
  expect(readerPage(99,2)).toBe(2)
  expect(readerPage(NaN,2)).toBe(1)
})
