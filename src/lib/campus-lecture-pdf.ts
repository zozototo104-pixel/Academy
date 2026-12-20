const LIMIT = 24 * 1024 * 1024;

// Eligibility/type/size probe for the in-hall viewer. The iframe then loads
// the same same-origin protected route directly: frame-src allows 'self'
// but not blob:, and phone browsers refuse blob: PDFs in frames anyway.
// The body is cancelled, never buffered; the download route re-checks
// program/cohort eligibility server-side on the framed request itself.
export async function probeLecturePdf(href:string,signal:AbortSignal,load:(href:string,init:RequestInit)=>Promise<Response>=fetch,limit=LIMIT) {
  if(!/^\/api\/books\/[A-Za-z0-9_-]+\/download$/.test(href))return null;
  const response=await load(href,{cache:"no-store",redirect:"error",signal});
  const type=response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const size=Number(response.headers.get("content-length"));
  await response.body?.cancel().catch(()=>{});
  if(!response.ok || type!=="application/pdf")return null;
  if(size>limit)return "large";
  return true;
}
