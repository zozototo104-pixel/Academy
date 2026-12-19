import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { Reception } from '../../src/components/campus/CampusHall'
import type { CampusContext } from '../../src/lib/campus-context'

const noop = () => {}
const draw = (data: CampusContext) => renderToStaticMarkup(
  <Reception data={data} choose={noop} interest={noop} openService={noop}/>,
)

test('actual reception renders account recovery instead of starting another admission', () => {
  const publicOffer = {desk:'admissions-officer',title:'عرض عام',detail:'تفاصيل',href:'/apply?program=qa',label:'فتح طلب الالتحاق'}
  const guest = {name:null,role:'GUEST',programs:[],cards:[publicOffer]} satisfies CampusContext
  expect(draw(guest)).toContain('فتح طلب الالتحاق')
  for (const [role, action] of [['UNVERIFIED','متابعة الحساب'],['DISABLED','تواصل مع الإدارة']] as const) {
    const html = draw({...guest,role,name:'طالب'})
    expect(html).toContain(action)
    expect(html).not.toContain('فتح طلب الالتحاق')
    expect(html).not.toContain('مجال العمل أو التخصص')
    expect(html).not.toContain('عرض عام')
  }
})
