import {describe,expect,test} from 'bun:test'
import {canManageMaterial,materialBookMatches,materialOverdue} from '../../src/lib/learning-material-policy'
const admin={id:'a',role:'ADMIN'},supervisor={id:'s',role:'SUPERVISOR'},other={id:'o',role:'SUPERVISOR'}
describe('material delivery coordination',()=>{
  test('assigned supervisor receives; admin alone confirms',()=>{
    expect(canManageMaterial(supervisor,'s','EXPECTED','receive')).toBe(true)
    expect(canManageMaterial(other,'s','EXPECTED','receive')).toBe(false)
    expect(canManageMaterial(supervisor,'s','RECEIVED','confirm')).toBe(false)
    expect(canManageMaterial(admin,'s','RECEIVED','confirm')).toBe(true)
    expect(canManageMaterial(admin,'s','CONFIRMED','receive')).toBe(false)
  })
  test('book must belong to same program and semester',()=>{
    const book={programId:'p',semester:1}
    expect(materialBookMatches(book,'p',1)).toBe(true)
    expect(materialBookMatches(book,'other',1)).toBe(false)
    expect(materialBookMatches(book,'p',2)).toBe(false)
    expect(materialBookMatches({...book,semester:null},'p',2)).toBe(true)
  })
  test('missing source remains overdue even after receipt confirmation',()=>{
    const due=new Date('2026-12-01'),now=new Date('2026-12-02')
    expect(materialOverdue('CONFIRMED',false,due,now)).toBe(true)
    expect(materialOverdue('EXPECTED',true,due,now)).toBe(true)
    expect(materialOverdue('CONFIRMED',true,due,now)).toBe(false)
  })
})
