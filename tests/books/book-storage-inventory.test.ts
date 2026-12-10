import { expect, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { inventoryPage, inventoryTarget } from '../../scripts/inventory-book-storage'

const qaIdentity = 'project-fixture:br-approved-qa:academy_flexible_qa'

test('book inventory is restricted to designated QA or disposable local migration tests', () => {
  expect(inventoryTarget('postgresql://127.0.0.1/flexible_ci')).toBe('flexible_ci')
  expect(() => inventoryTarget('postgresql://qa.example.test/academy_flexible_qa')).toThrow('QA project and branch identity required')
  expect(() => inventoryTarget('postgresql://qa.example.test/academy_flexible_qa', 'x:br-qa:other')).toThrow()
  expect(inventoryTarget('postgresql://qa.example.test/academy_flexible_qa', qaIdentity)).toBe('academy_flexible_qa')
  expect(() => inventoryTarget('postgresql://qa.example.test/flexible_ci')).toThrow()
  expect(() => inventoryTarget('postgresql://127.0.0.1/production')).toThrow()
})

test('rejects a same-named different branch before querying book inventory', async () => {
  const queries: string[] = []
  const fakeDb = {
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback({
      $executeRaw: async (parts: TemplateStringsArray) => { queries.push(parts.join('?')) },
      $queryRaw: async (parts: TemplateStringsArray) => {
        queries.push(parts.join('?'))
        return parts[0].includes('current_database()')
          ? [{ name: 'academy_flexible_qa', projectId: 'project-fixture', branchId: 'br-other-fixture' }]
          : []
      },
    }),
  } as unknown as PrismaClient
  await expect(inventoryPage(fakeDb, 'academy_flexible_qa', '', 10, qaIdentity)).rejects.toThrow('QA database identity mismatch')
  expect(queries).toHaveLength(2)
  expect(queries[0]).toContain('SET TRANSACTION READ ONLY')
  expect(queries.some(sql => sql.includes('FROM "Book"'))).toBe(false)
})

test('accepts matching QA identity but does not report it or inspect storage', async () => {
  const queries: string[] = []
  const fakeDb = {
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback({
      $executeRaw: async (parts: TemplateStringsArray) => { queries.push(parts.join('?')) },
      $queryRaw: async (parts: TemplateStringsArray) => {
        queries.push(parts.join('?'))
        return parts[0].includes('current_database()')
          ? [{ name: 'academy_flexible_qa', projectId: 'project-fixture', branchId: 'br-approved-qa' }]
          : []
      },
    }),
  } as unknown as PrismaClient
  const result = await inventoryPage(fakeDb, 'academy_flexible_qa', '', 10, qaIdentity)
  expect(result).toMatchObject({ mode: 'dry-run', checkedDatabase: 'academy_flexible_qa', objectsRead: 0, objectsChanged: 0 })
  expect(JSON.stringify(result)).not.toContain('br-approved-qa')
  expect(queries.filter(sql => sql.includes('FROM "Book"'))).toHaveLength(1)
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
