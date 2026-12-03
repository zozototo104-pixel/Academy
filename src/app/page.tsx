import AppShellClient from '@/components/aact/AppShellClient'
import { routeStateFromLocation } from '@/lib/app-routes'

type PageProps = { searchParams: Promise<Record<string, string | string[] | undefined>> }

export default async function Home({ searchParams }: PageProps) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value === 'string') params.set(key, value)
    else if (Array.isArray(value)) for (const item of value) params.append(key, item)
  }
  return <AppShellClient initialView={routeStateFromLocation('/', params.toString()).view} />
}
