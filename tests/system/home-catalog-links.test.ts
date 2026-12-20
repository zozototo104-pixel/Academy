import { expect, test } from 'bun:test'
import { homeCatalogDestination } from '../../src/lib/home-catalog-links'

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
