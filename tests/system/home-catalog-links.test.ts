import { expect, test } from 'bun:test'
import { homeCatalogDestination, homeCatalogEntryAvailable } from '../../src/lib/home-catalog-links'

const serviceSlugs = ['ready-packages-self-learning', 'consulting-section']

test('home featured links open details only for a catalog record that exists', () => {
  expect(homeCatalogDestination(
    'ready-packages-self-learning',
    ['ready-packages-self-learning'],
    true,
    serviceSlugs,
  )).toEqual({ kind: 'detail', slug: 'ready-packages-self-learning' })

  // The QA preview catalog has no ready-packages row: the static home link
  // must land on the existing service-request list, never a dead detail page.
  expect(homeCatalogDestination(
    'ready-packages-self-learning',
    ['campus-247-qa-master'],
    true,
    serviceSlugs,
  )).toEqual({ kind: 'programs', filter: 'SERVICE' })
})

test('unknown or still-loading catalog state never guesses a detail page', () => {
  expect(homeCatalogDestination(
    'ready-packages-self-learning',
    [],
    false,
    serviceSlugs,
  )).toEqual({ kind: 'programs', filter: 'SERVICE' })

  expect(homeCatalogDestination(
    'professional-consulting-skills',
    [],
    true,
    serviceSlugs,
  )).toEqual({ kind: 'programs', filter: 'ALL' })
})

test('a cached catalog entry never opens details before the live list arrives', () => {
  // Service is in the saved list, but the live request is still late or has
  // failed: the saved row may be stale, so land on the service list.
  expect(homeCatalogDestination(
    'ready-packages-self-learning',
    ['ready-packages-self-learning'],
    false,
    serviceSlugs,
  )).toEqual({ kind: 'programs', filter: 'SERVICE' })

  // Live list arrived without the service: same safe landing.
  expect(homeCatalogDestination(
    'ready-packages-self-learning',
    ['campus-247-qa-master'],
    true,
    serviceSlugs,
  )).toEqual({ kind: 'programs', filter: 'SERVICE' })
})

test('home view gates detail links on the live catalog, not cached display state', async () => {
  const source = await Bun.file(new URL('../../src/components/aact/HomeView.tsx', import.meta.url)).text()
  expect(source).toContain('setCatalogLive(true)')
  expect(source).not.toContain('const catalogKnown = !loading')
})

test('featured ticker entry is available only when the live catalog proves it', async () => {
  // Live catalog without the ready-packages service (QA preview): the ticker
  // must not present a working card that lands on an empty SERVICE list.
  expect(homeCatalogEntryAvailable(
    'ready-packages-self-learning',
    ['campus-247-qa-master'],
    true,
  )).toBe(false)

  // Cached-only presence proves nothing until the live list arrives.
  expect(homeCatalogEntryAvailable(
    'ready-packages-self-learning',
    ['ready-packages-self-learning'],
    false,
  )).toBe(false)

  expect(homeCatalogEntryAvailable(
    'ready-packages-self-learning',
    ['ready-packages-self-learning'],
    true,
  )).toBe(true)

  const source = await Bun.file(new URL('../../src/components/aact/HomeView.tsx', import.meta.url)).text()
  expect(source).toContain('homeCatalogEntryAvailable')
  expect(source).toContain('غير متاحة حالياً')
})
