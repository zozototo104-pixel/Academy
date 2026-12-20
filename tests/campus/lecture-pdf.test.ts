import {expect,test} from 'bun:test'
import {readFileSync} from 'node:fs'
import {probeLecturePdf} from '../../src/lib/campus-lecture-pdf'

const book='/api/books/official-123/download'
const signal=new AbortController().signal
test('probes the original protected PDF without buffering it or following redirects',async()=>{
  let cancelled=false
  const body=new ReadableStream({cancel(){cancelled=true}})
  const result=await probeLecturePdf(book,signal,async(href,init)=>{
    expect(href).toBe(book)
    expect(init).toEqual({cache:'no-store',redirect:'error',signal})
    return new Response(body,{headers:{'content-type':'application/pdf','content-length':'9'}})
  })
  expect(result).toBe(true)
  expect(cancelled).toBe(true)
})
test('does not fetch arbitrary paths or accept unauthorised/non-PDF bodies',async()=>{
  expect(await probeLecturePdf('https://outside.invalid/a.pdf',signal,async()=>{throw Error('unexpected fetch')})).toBeNull()
  expect(await probeLecturePdf(book,signal,async()=>new Response('{}',{status:404,headers:{'content-type':'application/json'}}))).toBeNull()
  expect(await probeLecturePdf(book,signal,async()=>new Response('<html/>',{headers:{'content-type':'text/html'}}))).toBeNull()
})
test('keeps oversized files out of the in-hall viewer when size is declared',async()=>{
  const load=async()=>new Response('12345',{headers:{'content-type':'application/pdf','content-length':'5'}})
  expect(await probeLecturePdf(book,signal,load,4)).toBe('large')
})
test('viewer frames the same-origin protected route, never a blob URL',()=>{
  const view=readFileSync(new URL('../../src/components/campus/LecturePdfView.tsx',import.meta.url),'utf8')
  expect(view).not.toContain('createObjectURL')
  expect(view).not.toContain('blob:')
  expect(view).toContain('<iframe src={href}')
  expect(view).toContain('افتح في عارض المنصة')
})
