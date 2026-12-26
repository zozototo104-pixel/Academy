import { createHash } from 'node:crypto'

export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export const bookKey = (id: string) => 'CAMPUS_READ_' + hash(id)
export const sourceSelect = { storageKey:true, storageProvider:true, fileUrl:true, link:true, data:true, fileName:true, mimeType:true } as const
export function edition(b: Record<keyof typeof sourceSelect,string|null>) {
  return hash(JSON.stringify([b.storageProvider,b.storageKey,b.fileUrl,b.link,b.fileName,b.mimeType,b.data ? hash(b.data) : null]))
}

export function readerKey(userId:string,id:string,version:string) {
  return hash('reader:'+userId+':'+id+':'+version)
}
