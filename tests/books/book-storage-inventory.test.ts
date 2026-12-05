import { expect, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { inventoryPage, inventoryTarget } from '../../scripts/inventory-book-storage'

test('book inventory is restricted to designated QA or disposable local migration tests', () => {
  expect(inventoryTarget('postgresql://127.0.0.1/flexible_ci')).toBe('flexible_ci')
  expect(inventoryTarget('postgresql://qa.example.test/academy_flexible_qa')).toBe('academy_flexible_qa')
  expect(() => inventoryTarget('postgresql://qa.example.test/flexible_ci')).toThrow()
  expect(() => inventoryTarget('postgresql://127.0.0.1/production')).toThrow()
})

const raw = process.env.FLEXIBLE_LEARNING_TEST_DB
const pg = raw ? test : test.skip
pg('metadata-only pages resume without including URLs or base64 data', async () => {
  if (!raw || inventoryTarget(raw) !== 'flexible_ci') throw Error('Disposable local database required')
  const db = new PrismaClient({datasources:{db:{url:raw}}})
  const id = 'book-inventory-'+crypto.randomUUID()
  try {
    await db.program.create({data:{id,slug:id,titleAr:id,description:'QA',category:'DIPLOMA'}})
    await db.book.createMany({data:[
      {id:id+'a',programId:id,title:'fixture-a',link:'https://example.test/restricted-fixture',data:'SYNTHETIC-ONLY'},
      {id:id+'b',programId:id,title:'fixture-b',fileUrl:'/uploads/books/fixture.pdf'},
    ]})
    const first = await inventoryPage(db,'flexible_ci',id,1)
    expect(first.records).toEqual([{id:id+'a',keyed:false,objectStore:false,historicLocal:false,externalRef:true,embedded:true}])
    expect(first.next).toBe(id+'a')
    const second = await inventoryPage(db,'flexible_ci',first.next!,1)
    expect(second.records).toEqual([{id:id+'b',keyed:false,objectStore:false,historicLocal:true,externalRef:false,embedded:false}])
    for (const report of [first,second]) {
      expect(report.objectsChanged).toBe(0)
      expect(report.publicAccess).toBe('not-tested')
      expect(JSON.stringify(report)).not.toContain('restricted-fixture')
      expect(JSON.stringify(report)).not.toContain('SYNTHETIC-ONLY')
    }
  } finally {
    try { await db.book.deleteMany({where:{programId:id}}); await db.program.deleteMany({where:{id}}) }
    finally { await db.$disconnect() }
  }
})
