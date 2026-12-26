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

test('active reception groups records by desk while keeping the next appointment visible',()=>{
  const item = {desk:'finance-scholarships',title:'فاتورة الفصل',detail:'المبلغ الأول',href:'/dashboard?tab=payments',label:'عرض الفواتير'}
  const html=draw({name:'QA',role:'STUDENT',programs:[{id:'qa',title:'تجريبي',supervisor:null,state:'active'}],
    personalMeetings:[{kind:'دعوة شخصية',startsAt:'2032-10-01T09:00:00Z',detail:'لقاء الدكتور',href:'/campus/meeting/claimed/mine',label:'تفاصيل اللقاء'}],
    cards:[item,{...item,detail:'المبلغ الثاني'}]})
  expect(html.split('<details')[0]).toContain('لقاء الدكتور')
  expect(html.match(/<details/g)).toHaveLength(1)
  expect(html).toContain('(2)')
  expect(html).toContain('المبلغ الثاني')
})
