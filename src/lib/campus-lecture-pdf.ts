const LIMIT = 24 * 1024 * 1024;

export async function readLecturePdf(href:string,signal:AbortSignal,load:(href:string,init:RequestInit)=>Promise<Response>=fetch,limit=LIMIT) {
  if(!/^\/api\/books\/[A-Za-z0-9_-]+\/download$/.test(href))return null;
  const response=await load(href,{cache:"no-store",redirect:"error",signal});
  const type=response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if(!response.ok || type!=="application/pdf" || !response.body)return null;
  if(Number(response.headers.get("content-length"))>limit){await response.body.cancel();return "large"}
  const reader=response.body.getReader();
  const chunks:ArrayBuffer[]=[];
  let size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>limit){await reader.cancel();return "large"}
      const chunk=new ArrayBuffer(value.byteLength);
      new Uint8Array(chunk).set(value);
      chunks.push(chunk);
    }
    return size ? new Blob(chunks,{type:"application/pdf"}) : null;
  }finally{reader.releaseLock()}
}
