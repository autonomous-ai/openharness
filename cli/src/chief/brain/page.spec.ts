import { describe, expect, it } from 'vitest'
import { freshPage, lineTime, PAGE_BYTES, projects, stamp, writeSection } from './page.js'

const now = new Date(2026, 11, 29, 14, 30).getTime()
const HOUR = 60 * 60_000
const page = (at: number, ...lines: string[]) => lines.map((l) => `${l} (${stamp(at)})`).join('\n')
const written = (...args: Parameters<typeof writeSection>) => {
  const done = writeSection(...args)
  if (!done.ok) throw new Error(done.why)
  return done.page
}

describe('the page', () => {
  it('writes one project and leaves the others as they are', () => {
    const first = written('', 'Mirror', page(now - HOUR, 'The login works'), now)
    const both = written(first, 'Harness Pro', page(now, '- The speaker plays long answers', 'Next: the test on the device'), now)
    expect(both).toBe('## Harness Pro\n- The speaker plays long answers (29 Dec 14:30)\n- Next: the test on the device (29 Dec 14:30)\n\n## Mirror\n- The login works (29 Dec 13:30)\n')
    expect(written(both, 'harness pro', page(now, 'Done'), now)).toBe('## harness pro\n- Done (29 Dec 14:30)\n\n## Mirror\n- The login works (29 Dec 13:30)\n')
    expect(projects(both)).toEqual(['Harness Pro', 'Mirror'])
  })

  it('takes its lines as a list, a text, or a list written as a text', () => {
    const lines = ['The login works (29 Dec 14:30)', '- Next: the profile (29 Dec 14:30)']
    for (const said of [lines, lines.join('\n'), JSON.stringify(lines)]) {
      expect(written('', 'Mirror', said, now)).toBe('## Mirror\n- The login works (29 Dec 14:30)\n- Next: the profile (29 Dec 14:30)\n')
    }
  })

  it('takes a project off when nothing is written for it', () => {
    for (const nothing of ['', [], '[]']) expect(written(written('', 'Mirror', page(now, 'Done'), now), 'Mirror', nothing, now)).toBe('')
  })

  it('refuses a line with no time, or one that has not come yet', () => {
    expect(writeSection('', 'Mirror', 'The login works', now)).toMatchObject({ ok: false, why: expect.stringContaining('(29 Dec 14:30)') })
    expect(writeSection('', 'Mirror', page(now + HOUR, 'The login works'), now)).toMatchObject({ ok: false, why: expect.stringContaining('not come yet') })
    expect(writeSection('', ' ', page(now, 'The login works'), now).ok).toBe(false)
  })

  it('refuses a list of everything', () => {
    expect(writeSection('', 'Mirror', page(now, ...Array.from({ length: 7 }, (_, i) => `Line ${i}`)), now).ok).toBe(false)
    expect(writeSection('', 'Mirror', page(now, 'x'.repeat(300)), now).ok).toBe(false)
  })

  it('drops old news, line by line and then the project', () => {
    const old = `## Mirror\n- Old (${stamp(now - 73 * HOUR)})\n- New (${stamp(now)})\n\n## Gone\n- Old (${stamp(now - 100 * HOUR)})\n- No time at all\n`
    expect(freshPage(old, now)).toBe('## Mirror\n- New (29 Dec 14:30)\n')
  })

  it('keeps to its size by leaving out what moved longest ago', () => {
    let text = ''
    for (let i = 0; i < 40; i++) text = written(text, `Project ${i}`, page(now - (40 - i) * 60_000, 'word '.repeat(40).trim()), now)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(PAGE_BYTES)
    expect(projects(text)[0]).toBe('Project 39')
    expect(projects(text)).not.toContain('Project 0')
  })

  it('reads a time of last December in January', () => {
    const january = new Date(2027, 0, 1, 9, 0).getTime()
    expect(lineTime('Shipped (31 Dec 18:00)', january)).toBe(new Date(2026, 11, 31, 18, 0).getTime())
    expect(lineTime('Shipped', january)).toBeUndefined()
  })
})
