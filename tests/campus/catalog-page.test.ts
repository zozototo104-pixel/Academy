import { expect, test } from 'bun:test'
import { catalogPage, type CatalogMode } from '../../src/lib/campus-catalog-page'

function fixture(count: number, match: (i: number) => boolean) {
  const rows = Array.from({ length: count }, (_, i) => ({
    id: String(i).padStart(4, '0'), mode: match(i) ? 'download' : 'private',
  }))
  const reads: [string, number][] = []
  const load = (after = '', mode: CatalogMode = 'download', budget?: number) => catalogPage(after, mode, async (cursor, take) => {
    reads.push([cursor, take])
    return rows.filter(row => row.id > cursor).slice(0, take)
  }, budget)
  return {load, reads}
}

test('a book past the first catalogue page appears in the first filtered result', async () => {
  const { load, reads } = fixture(45, i => i === 32)
  expect(await load()).toEqual({ items: [{id:'0032', mode:'download'}], nextAfter:null, scanIncomplete:false })
  expect(reads).toEqual([['',100]])
})

test('filter cursor follows the twentieth match, not the last row fetched', async () => {
  const { load } = fixture(185, i => i%4 === 0)
  const first=await load()
  const second=await load(first.nextAfter!)
  const third=await load(second.nextAfter!)
  const seen = [first,second,third].flatMap(page=>page.items.map(x=>Number(x.id)))
  expect([first.items.length,second.items.length,third.items.length]).toEqual([20,20,7])
  expect(seen).toEqual(Array.from({length:47},(_,i)=>i*4))
  expect(third.nextAfter).toBeNull()
})

test('a sparse filter can continue after a bounded scan without claiming no match', async () => {
  const { load, reads } = fixture(245, i => i===213)
  const first = await load('', 'download', 200)
  expect(first).toEqual({items:[],nextAfter:'0199',scanIncomplete:true})
  expect(reads).toEqual([['',100],['0099',100]])
  const next = await load(first.nextAfter!, 'download', 200)
  expect(next.items).toEqual([{id:'0213',mode:'download'}])
  expect(next.nextAfter).toBeNull()
})

test('unfiltered pagination reads only one bounded page', async () => {
  const { load, reads } = fixture(45, i=>i % 2 === 0)
  expect((await load('', 'all')).nextAfter).toBe('0019')
  const second = await load('0019', 'all')
  expect(second.items[0].id).toBe('0020')
  expect(second.nextAfter).toBe('0039')
  expect(reads).toEqual([['',21],['0019',21]])
})
