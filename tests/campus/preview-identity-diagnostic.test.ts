import {expect,test} from 'bun:test'
import {previewIdentityFailureDiagnostic} from '../../scripts/preview-migration-retry'

test('preview identity diagnostics expose only stage, duration and known codes',()=>{
  expect(previewIdentityFailureDiagnostic('runtime',1225.5,{errorCode:'P1001',message:'postgres://syntheticSecret@fixture.invalid'}))
    .toBe('QA_IDENTITY_QUERY_DIAGNOSTIC stage=runtime elapsedMs=1226 prisma=P1001 sqlstate=unknown')
  expect(previewIdentityFailureDiagnostic('migration',30,{code:'P2010',meta:{code:'42501',message:'sensitive text'}}))
    .toBe('QA_IDENTITY_QUERY_DIAGNOSTIC stage=migration elapsedMs=30 prisma=P2010 sqlstate=42501')
  expect(previewIdentityFailureDiagnostic('shared',NaN,{code:'inline secret',meta:{code:'XXXXX'},message:'keep private'}))
    .toBe('QA_IDENTITY_QUERY_DIAGNOSTIC stage=shared elapsedMs=0 prisma=unknown sqlstate=unknown')
})
