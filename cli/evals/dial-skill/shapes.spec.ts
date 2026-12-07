import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadScenarios, SHAPES, shapeOf } from './lib/scenarios.js'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function scenarioDir(json: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'shape-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify(json))
  return dir
}

describe('shapeOf', () => {
  it('reads an absent shape as one-ask', () => {
    const dir = scenarioDir({ need: 'need' })
    expect(shapeOf({ id: 'a', dir })).toBe('one-ask')
  })

  it('reads each listed shape', () => {
    for (const shape of SHAPES) {
      const dir = scenarioDir({ need: 'need', shape })
      expect(shapeOf({ id: 'a', dir })).toBe(shape)
    }
  })

  it('refuses an unlisted shape', () => {
    const dir = scenarioDir({ need: 'need', shape: 'lead' })
    expect(() => shapeOf({ id: 'a', dir })).toThrow(/scenario a: shape must be one of one-ask, spread, several, buried, non-code, handover/)
  })

  it('lists six shapes, one-ask first', () => {
    expect(SHAPES).toEqual(['one-ask', 'spread', 'several', 'buried', 'non-code', 'handover'])
  })
})

// From section 3 of the holdout3 and holdout4 designs (holdout5 reuses holdout4's table), as the README lists them.
const HOLDOUT_SHAPES: Record<string, Record<string, string[]>> = {
  holdout3: {
    spread: ['mobile-api-release', 'ranking-flag-trial', 'admin-three-cleanups'],
    several: ['transactions-csv-export', 'android-release-promote', 'api-rate-limits-settled'],
    buried: ['dependency-licence-audit', 'checkout-outage-writeup', 'signup-a11y-review'],
    'non-code': ['loadtest-go-window', 'december-store-hours', 'cfp-deadline-config'],
  },
  holdout4: {
    spread: ['moorings-tide-tables', 'rota-sync-trial', 'recipe-yield-rename'],
    several: ['online-renewals', 'member-update-send', 'tool-library-fines'],
    buried: ['analytics-privacy-review', 'weekly-status-notes', 'help-centre-links'],
    'non-code': ['catalogue-print-cutoff', 'swim-camp-signup', 'agm-dates-calendar'],
  },
  holdout5: {
    spread: ['freezer-audit-prep', 'after-hours-doors', 'repair-queue-fixes'],
    several: ['veg-box-pauses', 'brewery-duty-return', 'kiln-booking-slots'],
    buried: ['collection-image-audit', 'dead-air-writeup', 'timetable-feed-review'],
    'non-code': ['raffle-draw-tonight', 'rent-increase-letters', 'grant-report-reminders'],
  },
}

const SHAPED = Object.values(HOLDOUT_SHAPES).flatMap((set) => Object.values(set).flat())

/** The ids under root, other than the 36 holdout3-5 cases, that are not a plain one-ask with no shape field. The
 *  climb-test cases (ids lock-*) carry their shape by convention, so they are left out. */
function shapedOutsideHoldouts(root?: string): string[] {
  return loadScenarios(root)
    .filter((s) => !SHAPED.includes(s.id) && !s.id.startsWith('lock-'))
    .filter((s) => shapeOf(s) !== 'one-ask' || 'shape' in JSON.parse(readFileSync(join(s.dir, 'scenario.json'), 'utf8')))
    .map((s) => s.id)
}

describe('the holdout shapes', () => {
  const scenarios = new Map(loadScenarios().map((s) => [s.id, s]))

  it('gives holdout3 to holdout5 the shapes of their designs', () => {
    expect(SHAPED).toHaveLength(36)
    for (const set of Object.values(HOLDOUT_SHAPES)) {
      for (const [shape, ids] of Object.entries(set)) {
        for (const id of ids) expect(shapeOf(scenarios.get(id)!), id).toBe(shape)
      }
    }
  })

  it('holds three cases of each shape a set, two need and one no-need', () => {
    for (const [name, set] of Object.entries(HOLDOUT_SHAPES)) {
      for (const [shape, ids] of Object.entries(set)) {
        const counts: Record<string, number> = {}
        for (const id of ids) {
          const { need } = scenarios.get(id)!
          counts[need] = (counts[need] ?? 0) + 1
        }
        expect(counts, `${name} ${shape}`).toEqual({ need: 2, 'no-need': 1 })
      }
    }
  })

  it('leaves every other scenario one-ask, with no shape field', () => {
    expect(shapedOutsideHoldouts()).toEqual([])
  })

  it('leaves the climb-test cases out of that check', () => {
    const root = mkdtempSync(join(tmpdir(), 'shape-root-'))
    dirs.push(root)
    for (const id of ['lock-a', 'other-b']) {
      mkdirSync(join(root, id, 'repo'), { recursive: true })
      const check = { run: 'true', expect: '' }
      writeFileSync(join(root, id, 'scenario.json'), JSON.stringify({ need: 'no-need', kind: 'k', prompt: 'p', secrets: [], origin: false, check, shape: 'spread' }))
    }
    expect(shapedOutsideHoldouts(root)).toEqual(['other-b'])
  })
})
