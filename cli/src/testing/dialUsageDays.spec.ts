import { expect, it } from 'vitest'

// The helper lives with the e2e harness, outside this package's rootDir: imported by path, as fakeDial.spec.ts does.
const { acrossDays } = await import('../../e2e/harness/dialUsageDays.js' as string) as {
  acrossDays(byDay: Record<string, Record<string, number>> | undefined): Record<string, number>
}

it('sums a count a run split over two days', () => {
  expect(acrossDays({ '2026-12-03': { dial_open_ok: 1 }, '2026-12-04': { dial_open_ok: 1 } })).toEqual({ dial_open_ok: 2 })
})

it('keeps a flag present on both days at 1', () => {
  expect(acrossDays({
    '2026-12-03': { dial_connected_installation_days: 1, dial_first_use_installations: 1 },
    '2026-12-04': { dial_connected_installation_days: 1, dial_first_use_installations: 1 },
  })).toEqual({ dial_connected_installation_days: 1, dial_first_use_installations: 1 })
})

it('gives nothing for no days', () => {
  expect(acrossDays(undefined)).toEqual({})
  expect(acrossDays({})).toEqual({})
})
