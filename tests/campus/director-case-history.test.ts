import {expect,test} from 'bun:test'
import {updateDirectorHistory} from '../../src/lib/campus-director-case-history'

test('older director recommendations append without dropping newer rows or duplicating a boundary',()=>{
  const current={rows:[{id:'new'},{id:'boundary'}],nextCursor:'page-2'}
  const next=updateDirectorHistory(current,{rows:[{id:'boundary'},{id:'older'}],nextCursor:'page-3'},true)
  expect(next).toEqual({rows:[{id:'new'},{id:'boundary'},{id:'older'}],nextCursor:'page-3'})
  expect(updateDirectorHistory(next,{rows:[{id:'oldest'}],nextCursor:null},true))
    .toEqual({rows:[{id:'new'},{id:'boundary'},{id:'older'},{id:'oldest'}],nextCursor:null})
})

test('an unavailable older page preserves both the visible archive and the retry cursor',()=>{
  const current={rows:[{id:'visible'}],nextCursor:'retry-this-page'}
  expect(updateDirectorHistory(current,null,true)).toBe(current)
  expect(updateDirectorHistory(current,null,false)).toEqual({rows:null,nextCursor:null})
  expect(updateDirectorHistory(current,{rows:[{id:'linked-decision'}],nextCursor:null},false))
    .toEqual({rows:[{id:'linked-decision'}],nextCursor:null})
})
