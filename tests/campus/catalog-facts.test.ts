import { expect, test } from 'bun:test'

test('catalog returns public open study programmes only and separates denial from empty results', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    mock.module('@prisma/client',()=>({Prisma:{JsonNull:null,DbNull:null},PrismaClient:class{}}))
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

test('catalog exposes only published USD fees and training hours, not guessed duration', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    mock.module('@prisma/client',()=>({Prisma:{JsonNull:null,DbNull:null},PrismaClient:class{}}))
    import assert from 'node:assert/strict'
    const row={slug:'public',titleAr:'متاح',titleEn:null,category:'DIPLOMA',
      credentialType:null,active:true,registrationStatus:'OPEN',admissionRules:{private:'do not copy'}}
    mock.module('@/lib/db',()=>({db:{program:{findMany:async ({select}) => {
      assert.equal(select.price,true); assert.equal(select.hours,true)
      return [
        {...row,price:0,hours:24},
        {...row,slug:'public-unknown',titleAr:'بدون تفاصيل',price:null,hours:null},
        {...row,slug:'invalid',titleAr:'قيم غير صالحة',price:-1,hours:0},
        {...row,slug:'closed',titleAr:'مغلق',registrationStatus:'CLOSED',price:91,hours:10},
      ]
    }}}}))
    const {readCampusCatalogFacts}=await import('./src/lib/campus-catalog-facts.ts')
    assert.deepEqual(await readCampusCatalogFacts(),{status:'ok',truncated:false,programs:[
      {title:'متاح',category:'DIPLOMA',publishedPriceUsd:0,trainingHours:24},
      {title:'بدون تفاصيل',category:'DIPLOMA'},
      {title:'قيم غير صالحة',category:'DIPLOMA'},
    ]})
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})

test('catalog reads the published duration only when the public profile shows it', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    mock.module('@prisma/client',()=>({Prisma:{JsonNull:null,DbNull:null},PrismaClient:class{}}))
    import assert from 'node:assert/strict'
    const row={slug:'public',titleAr:'متاح',titleEn:null,category:'MASTERS',
      credentialType:null,active:true,registrationStatus:'OPEN',price:null,hours:72}
    mock.module('@/lib/db',()=>({db:{program:{findMany:async () => [
      {...row,admissionRules:{academicProfile:{durationLabel:'سنة دراسية مع مشروع',internalNote:'خاصة'}}},
      {...row,slug:'public-hidden',titleAr:'المدة مخفية',
        admissionRules:{academicProfile:{durationLabel:'لا تعرضني',hiddenSections:['duration']}}},
      {...row,slug:'public-empty',titleAr:'المدة غير مذكورة',admissionRules:{}},
    ]}}}))
    const {readCampusCatalogFacts}=await import('./src/lib/campus-catalog-facts.ts')
    assert.deepEqual(await readCampusCatalogFacts(),{status:'ok',truncated:false,programs:[
      {title:'متاح',category:'MASTERS',trainingHours:72,publishedDurationLabel:'سنة دراسية مع مشروع'},
      {title:'المدة مخفية',category:'MASTERS',trainingHours:72},
      {title:'المدة غير مذكورة',category:'MASTERS',trainingHours:72},
    ]})
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})

test('requested public requirements are read only for open visible programmes', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    mock.module('@prisma/client',()=>({Prisma:{JsonNull:null,DbNull:null},PrismaClient:class{}}))
    import assert from 'node:assert/strict'
    const row={slug:'open',titleAr:'مفتوح',titleEn:null,category:'MASTERS',credentialType:null,
      active:true,registrationStatus:'OPEN',admissionRules:{minAge:22,customRules:'not in the typed result'}}
    mock.module('@/lib/db',()=>({db:{program:{findMany:async () => [
      row,{...row,slug:'closed',titleAr:'مغلق',registrationStatus:'CLOSED'},
    ]}}}))
    const {readCampusCatalogFacts}=await import('./src/lib/campus-catalog-facts.ts')
    assert.deepEqual((await readCampusCatalogFacts({includeAdmissionRequirements:true})).programs,[
      { title:'مفتوح', category:'MASTERS', publishedAdmissionRequirements:{minEducation:'BACHELOR',minAge:22,
        requireMasterForDoctorate:false,allowExperienceEquivalency:false} },
    ])
    assert.deepEqual((await readCampusCatalogFacts()).programs,[{title:'مفتوح',category:'MASTERS'}])
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})

test('targeted public catalogue finds programmes beyond its cap and keeps both sides of a comparison', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    mock.module('@prisma/client',()=>({Prisma:{JsonNull:null,DbNull:null},PrismaClient:class{}}))
    import assert from 'node:assert/strict'
    const row={titleEn:null,category:'DIPLOMA',credentialType:null,active:true,registrationStatus:'OPEN',admissionRules:{}}
    mock.module('@/lib/db',()=>({db:{program:{findMany:async () => [
      ...Array.from({length:16},(_,i)=>({...row,slug:'sample-'+i,titleAr:'دبلوم إدارة '+i})),
      {...row,slug:'crisis',titleAr:'إدارة الأزمات'},
      {...row,slug:'closed',titleAr:'التخصص المخفي',registrationStatus:'CLOSED'},
    ]}}}))
    const {readCampusCatalogFacts}=await import('./src/lib/campus-catalog-facts.ts')
    assert.equal((await readCampusCatalogFacts()).programs.some(x=>x.title==='إدارة الأزمات'),false)
    const comparison=await readCampusCatalogFacts({focusTitles:['دبلوم ادارة','إدَارة الأزمات']})
    assert.equal(comparison.programs[1].title,'إدارة الأزمات')
    assert.equal(comparison.programs.length,12)
    assert.equal(comparison.truncated,true)
    assert.deepEqual(comparison.search,{matched:2,unmatched:0})
    const absent=await readCampusCatalogFacts({focusTitles:['التخصص المخفي','غير موجود']})
    assert.deepEqual(absent,{status:'ok',programs:[],truncated:false,search:{matched:0,unmatched:2}})
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})

test('a qualified search never confuses the same specialization across degrees', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    mock.module('@prisma/client',()=>({Prisma:{JsonNull:null,DbNull:null},PrismaClient:class{}}))
    import assert from 'node:assert/strict'
    const row={titleAr:'الإدارة المالية',titleEn:null,credentialType:null,active:true,registrationStatus:'OPEN',admissionRules:{}}
    mock.module('@/lib/db',()=>({db:{program:{findMany:async () => [
      {...row,slug:'dip',category:'DIPLOMA'},
      {...row,slug:'ms',category:'MASTERS'},
      {...row,slug:'phd',category:'DOCTORATE'},
    ]}}}))
    const {readCampusCatalogFacts}=await import('./src/lib/campus-catalog-facts.ts')
    const result=await readCampusCatalogFacts({focusTitles:['دبلوم الإدارة المالية','ماجستير الادارة الماليه']})
    assert.deepEqual(result.programs.map(x=>x.category),['DIPLOMA','MASTERS'])
    assert.deepEqual(result.search,{matched:2,unmatched:0})
    const missing=await readCampusCatalogFacts({focusTitles:['شهادة دولية الإدارة المالية','ماجستير الادارة الماليه']})
    assert.deepEqual(missing.programs.map(x=>x.category),['MASTERS'])
    assert.deepEqual(missing.search,{matched:1,unmatched:1})
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})

test('a named category is filtered before the cap so its thirteenth row still arrives', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    mock.module('@prisma/client',()=>({Prisma:{JsonNull:null,DbNull:null},PrismaClient:class{}}))
    import assert from 'node:assert/strict'
    const row={titleEn:null,credentialType:null,active:true,registrationStatus:'OPEN',admissionRules:{}}
    mock.module('@/lib/db',()=>({db:{program:{findMany:async () => [
      ...Array.from({length:12},(_,i)=>({...row,slug:'dip-'+i,titleAr:'دبلوم '+i,category:'DIPLOMA'})),
      {...row,slug:'cert-13',titleAr:'شهادة دولية في إدارة الجودة',category:'INTL_CERT'},
      {...row,slug:'cert-closed',titleAr:'شهادة مغلقة',category:'INTL_CERT',registrationStatus:'CLOSED'},
    ]}}}))
    const {readCampusCatalogFacts}=await import('./src/lib/campus-catalog-facts.ts')
    // Without the category the thirteenth row never reaches the answer.
    assert.equal((await readCampusCatalogFacts()).programs.some(x=>x.category==='INTL_CERT'),false)
    const filtered=await readCampusCatalogFacts({focusCategories:['INTL_CERT']})
    assert.deepEqual(filtered.programs.map(x=>x.title),['شهادة دولية في إدارة الجودة'])
    assert.equal(filtered.truncated,false)
    assert.deepEqual(filtered.categorySearch,{matched:1,unmatched:0})
    const absent=await readCampusCatalogFacts({focusCategories:['MASTERS']})
    assert.deepEqual(absent.programs,[])
    assert.deepEqual(absent.categorySearch,{matched:0,unmatched:1})
    // An unlisted category value is dropped, never a filter of its own.
    const invalid=await readCampusCatalogFacts({focusCategories:['SERVICE','x']})
    assert.equal(invalid.programs.length,12)
    assert.equal(invalid.categorySearch,undefined)
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})

test('structured public catalog intersects categories and specializations and projects only the requested aspect', () => {
  const result = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('@prisma/client',()=>({Prisma:{JsonNull:null,DbNull:null},PrismaClient:class{}}))
    const base={titleEn:null,credentialType:null,active:true,registrationStatus:'OPEN',price:0,hours:60,admissionRules:{academicProfile:{durationLabel:'ستة أشهر'}}}
    const rows=[
      {...base,slug:'lead-dip',titleAr:'القيادة',category:'DIPLOMA'},
      {...base,slug:'lead-mas',titleAr:'القيادة',category:'MASTERS'},
      {...base,slug:'finance-mas',titleAr:'الإدارة المالية',category:'MASTERS'},
    ]
    let select,where
    mock.module('@/lib/db',()=>({db:{program:{findMany:async args=>{
      select=args.select;where=args.where
      return rows.map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>select[key])))
    }}}}))
    const {readCampusCatalogFacts}=await import('./src/lib/campus-catalog-facts.ts')
    const {catalogFactsToTypedFacts}=await import('./src/lib/campus-agent.ts')
    const plan={tools:[{name:'programs.catalog'}],excluded:[],strictSource:true}
    const fee=await readCampusCatalogFacts({aspect:'fees',focusCategories:['MASTERS'],focusTitles:['القيادة']})
    assert.equal(fee.status,'ok');assert.equal(fee.programs.length,1)
    assert.deepEqual(fee.programs[0],{title:'القيادة',category:'MASTERS',publishedPriceUsd:0})
    assert.equal(select.price,true);assert.equal(select.hours,undefined);assert.equal(select.admissionRules,undefined)
    assert.ok(where.AND.some(clause=>clause.category?.in?.includes('MASTERS')))
    const feeFact=catalogFactsToTypedFacts(fee,plan,'fees')[0].value
    assert.match(feeFact,/0 دولار/);assert.doesNotMatch(feeFact,/الساعات التدريبية|مدة الدراسة المعلنة|الشروط العامة/)
    const duration=await readCampusCatalogFacts({aspect:'duration',focusCategories:['MASTERS'],focusTitles:['القيادة']})
    assert.equal(select.price,undefined);assert.equal(select.hours,true);assert.equal(select.admissionRules,true)
    assert.equal(duration.programs[0].publishedDurationLabel,'ستة أشهر')
    const durationFact=catalogFactsToTypedFacts(duration,plan,'duration')[0].value
    assert.match(durationFact,/ستة أشهر/);assert.doesNotMatch(durationFact,/الرسوم المنشورة|الشروط العامة/)
    const absent=await readCampusCatalogFacts({aspect:'fees',focusCategories:['DOCTORATE'],focusTitles:['القيادة']})
    assert.deepEqual(absent.programs,[]);assert.equal(absent.search.unmatched,1)
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:result.exitCode,error:result.stderr.toString()}).toEqual({exit:0,error:''})
})

test('catalogue scoped offering can disappear without declaring the public catalogue empty', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('@prisma/client',()=>({Prisma:{JsonNull:null,DbNull:null},PrismaClient:class{}}))
    const b={id:'b',slug:'other',titleAr:'برنامج آخر مفتوح',titleEn:null,category:'DIPLOMA',
      credentialType:null,active:true,registrationStatus:'OPEN',price:40}
    let queries=[]
    mock.module('@/lib/db',()=>({db:{program:{findMany:async ({where})=>{queries.push(where);return where.id ? [] : [b]}}}}))
    const {readCampusCatalogFacts}=await import('./src/lib/campus-catalog-facts.ts')
    const {catalogFactsToTypedFacts}=await import('./src/lib/campus-agent.ts')
    const plan={tools:[{name:'programs.catalog'}],excluded:[],strictSource:true}
    const scoped=await readCampusCatalogFacts({aspect:'fees',focusProgramId:'a'})
    assert.equal(queries[0].id,'a')
    assert.deepEqual(scoped.programs,[])
    assert.equal(scoped.focusedProgramNotFound,true)
    const fact=catalogFactsToTypedFacts(scoped,plan,'fees')[0]
    assert.equal(fact.outcome,'empty')
    assert.ok(fact.value.includes('البرنامج المحدد'))
    assert.ok(!['لا تظهر برامج دراسية مفتوحة','برنامج آخر مفتوح','40'].some(part=>fact.value.includes(part)))
    const broad=await readCampusCatalogFacts({aspect:'fees'})
    assert.equal(queries[1].id,undefined)
    assert.equal(broad.focusedProgramNotFound,undefined)
    const values=catalogFactsToTypedFacts(broad,plan,'fees').map(f=>f.value).join(' ')
    assert.ok(values.includes('برنامج آخر مفتوح'))
    assert.ok(values.includes('40 دولار'))
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
