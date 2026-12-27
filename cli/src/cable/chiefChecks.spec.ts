import { describe, expect, it } from 'vitest'
import { ChiefChecks } from './chiefChecks.js'

const pr = (n: number, ci = 'pending', state = 'Open') => ({
  url: 'https://github.com/team/repo/pull/' + n,
  status: 'found',
  state,
  ci,
})
const none = { passed: 0, failed: 0, merged: 0, closed: 0 }

describe('ChiefChecks', () => {
  it('starts with at most twelve unique verified open or draft checks', () => {
    const watch = new ChiefChecks()
    expect(watch.start([
      { ...pr(20), status: 'missing' },
      { ...pr(21), url: 'https://example.com/team/repo/pull/21' },
      pr(0), pr(22, 'passing'), pr(23, 'unknown'), pr(24, 'pending', 'Closed'), pr(25, 'failing', 'Merged'),
    ])).toBe(0)
    const same = { ...pr(1), url: pr(1).url.replace('team', 'Team') }
    expect(watch.start([same, ...Array.from({ length: 13 }, (_, i) => pr(i + 1))])).toBe(12)
    expect(watch.compare([pr(1, 'passing'), pr(12, 'passing'), pr(13, 'passing')])).toEqual({ ...none, passed: 2 })
    expect(watch.size).toBe(10)
    expect(watch.start([pr(5, 'failing', 'Draft')])).toBe(1)
    watch.clear()
    expect(watch.size).toBe(0)
    expect(watch.compare([pr(5, 'passing')])).toEqual(none)
  })

  it('reports only new failures and keeps watching through reruns', () => {
    const watch = new ChiefChecks()
    watch.start([pr(1), pr(2, 'failing', 'Draft')])
    const failed = [pr(1, 'failing'), pr(1, 'failing'), pr(2, 'failing')]
    expect(watch.compare(failed)).toEqual({ ...none, failed: 1 })
    expect(watch.compare(failed)).toEqual(none)
    expect(watch.size).toBe(2)
    expect(watch.compare([pr(2)])).toEqual(none)
    expect(watch.compare(failed)).toEqual({ ...none, failed: 1 })
    expect(watch.compare([pr(1, 'passing'), pr(2, 'passing', 'Draft')])).toEqual({ ...none, passed: 2 })
    expect(watch.size).toBe(0)
  })

  it('counts terminal outcomes once, with merge and closure taking precedence over CI', () => {
    const watch = new ChiefChecks()
    watch.start([pr(1), pr(2), pr(3, 'failing')])
    const rows = [pr(1, 'passing'), pr(2, 'passing', 'Closed'), pr(3, 'failing', 'Merged')]
    expect(watch.compare([...rows, ...rows])).toEqual({ passed: 1, failed: 0, merged: 1, closed: 1 })
    expect(watch.compare(rows)).toEqual(none)
    expect(watch.size).toBe(0)
  })

  it('keeps the previous state through missing, incomplete or conflicting readings', () => {
    const watch = new ChiefChecks()
    watch.start([pr(1)])
    const pass = pr(1, 'passing')
    expect(watch.compare([])).toEqual(none)
    expect(watch.compare([{ ...pass, status: 'error' }, { ...pass, state: undefined }, pr(2, 'passing')])).toEqual(none)
    expect(watch.compare([pr(1, 'unknown')])).toEqual(none)
    expect(watch.compare([pass, pr(1, 'failing')])).toEqual(none)
    expect(watch.compare([pr(1, 'failing')])).toEqual({ ...none, failed: 1 })
  })
})
