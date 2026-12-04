import { expect, it } from 'vitest'

// The helper lives with the e2e harness, outside this package's rootDir: imported by path, as fakeDial.spec.ts does.
type Days = Record<string, Record<string, number>>
const { acrossDays, takenDays } = await import('../../e2e/harness/dialUsageDays.js' as string) as {
  acrossDays(byDay: Days | undefined, flags?: ReadonlySet<string>): Record<string, number>
  takenDays(dial: { sent?: Days; closedThrough?: string | null } | undefined, days: Days): Days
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

it('keeps the flags it is given at 1 across two days while a count sums', () => {
  expect(acrossDays({
    '2026-12-03': { measurement_v2_installation_days: 1, health_cli_interactive_work_days: 1, launch_started: 1 },
    '2026-12-04': { measurement_v2_installation_days: 1, health_cli_interactive_work_days: 1, launch_started: 1 },
  }, new Set(['measurement_v2_installation_days', 'health_cli_interactive_work_days'])))
    .toEqual({ measurement_v2_installation_days: 1, health_cli_interactive_work_days: 1, launch_started: 2 })
})

it('keeps a flag sent twice on one day at 2, so a test still sees it', () => {
  expect(acrossDays({ '2026-12-03': { measurement_v2_installation_days: 2 }, '2026-12-04': { measurement_v2_installation_days: 1 } },
    new Set(['measurement_v2_installation_days']))).toEqual({ measurement_v2_installation_days: 2 })
})

it('gives nothing for no days', () => {
  expect(acrossDays(undefined)).toEqual({})
  expect(acrossDays({})).toEqual({})
})

it('takes a day the gateway closed, which its queue no longer holds as sent, as the devices\' file holds it', () => {
  const file = { '2026-12-03': { dial_open_ok: 1 }, '2026-12-04': { dial_open_ok: 1 } }
  expect(takenDays({ sent: { '2026-12-04': { dial_open_ok: 1 } }, closedThrough: '2026-12-03' }, file)).toEqual(file)
})

it('takes an open day as the queue sent it, and nothing of a day neither sent nor closed', () => {
  const file = { '2026-12-03': { dial_open_ok: 2 }, '2026-12-04': { dial_open_ok: 1 } }
  expect(takenDays({ sent: { '2026-12-03': { dial_open_ok: 1 } }, closedThrough: '2026-12-02' }, file))
    .toEqual({ '2026-12-03': { dial_open_ok: 1 } })
  expect(takenDays(undefined, file)).toEqual({})
})
