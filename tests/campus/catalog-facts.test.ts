import { expect, test } from 'bun:test'

test('catalog returns public open study programmes only and separates denial from empty results', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let failed=false,long=false,empty=false,spec
    const normal={slug:'published',titleAr:'برنامج منشور',titleEn:null,category:'DIPLOMA',
      credentialType:null,active:true,registrationStatus:'OPEN',admissionRules:{secret:'PRIVATE RULES'}}
    mock.module('@/lib/db',()=>({db:{program:{findMany:async x=>{
      spec=x
      if(failed)throw Error('PRIVATE DIAGNOSTIC')
      if(empty)return []
      if(long)return Array.from({length:13},(_,i)=>({...normal,titleAr:'برنامج '+i,slug:'p'+i}))
      return [
        normal,{...normal,titleAr:'مغلق',registrationStatus:'CLOSED'},
        {...normal,titleAr:'مخفي',active:false},{...normal,credentialType:'SERVICE',titleAr:'خدمة'},
        {...normal,category:'ACCREDITATION',titleAr:'اعتماد'},{...normal,slug:'qa-full-journey-qa',titleAr:'QA'},
        {...normal,titleEn:'QA Full Journey Program 4',titleAr:'QA2'},
        {...normal,slug:'launch-quality-diagnostic-program',titleAr:'QA3'},
      ]
    }}}}))
    const {readCampusCatalogFacts}=await import('./src/lib/campus-catalog-facts.ts')
    assert.deepEqual(await readCampusCatalogFacts(),{status:'ok',programs:[{title:'برنامج منشور',category:'DIPLOMA'}],truncated:false})
    assert.equal(spec.where.active,true)
    assert.equal(spec.where.registrationStatus,'OPEN')
    assert.equal(spec.select.enrollments,undefined)
    assert.equal(spec.select.units,undefined)
    long=true
    const cap=await readCampusCatalogFacts()
    assert.equal(cap.truncated,true)
    assert.equal(cap.programs.length,12)
    empty=true
    assert.deepEqual(await readCampusCatalogFacts(),{status:'ok',programs:[],truncated:false})
    failed=true
    assert.deepEqual(await readCampusCatalogFacts(),{status:'unavailable'})
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
