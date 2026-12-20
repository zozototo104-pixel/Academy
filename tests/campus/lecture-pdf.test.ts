import {expect,test} from 'bun:test'
import {readLecturePdf} from '../../src/lib/campus-lecture-pdf'

const book='/api/books/official-123/download'
const signal=new AbortController().signal
test('reads the original protected PDF and never follows redirects',async()=>{
  const data=new TextEncoder().encode('%PDF-1.4\n')
  const result=await readLecturePdf(book,signal,async(href,init)=>{
    expect(href).toBe(book)
    expect(init).toEqual({cache:'no-store',redirect:'error',signal})
    return new Response(data,{headers:{'content-type':'application/pdf'}})
  })
  expect(result instanceof Blob && await result.text()).toBe('%PDF-1.4\n')
})
test('does not fetch arbitrary paths or render unauthorised/non-PDF bodies',async()=>{
  expect(await readLecturePdf('https://outside.invalid/a.pdf',signal,async()=>{throw Error('unexpected fetch')})).toBeNull()
  expect(await readLecturePdf(book,signal,async()=>new Response('{}',{status:404,headers:{'content-type':'application/json'}}))).toBeNull()
  expect(await readLecturePdf(book,signal,async()=>new Response('<html/>',{headers:{'content-type':'text/html'}}))).toBeNull()
})
test('limits buffering even when the protected stream has no size header',async()=>{
  const load=async()=>new Response('12345',{headers:{'content-type':'application/pdf'}})
  expect(await readLecturePdf(book,signal,load,4)).toBe('large')
})
