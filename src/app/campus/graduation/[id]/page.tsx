import { Graduation } from '@/components/campus/Graduation'

export const metadata = { title: 'حفل التخرّج | الأكاديمية', robots: { index: false, follow: false } }

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <Graduation key={id} id={id}/>
}
