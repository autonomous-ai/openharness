/** Two computers of one person, each with a stand-in for what collect.ts reads there. */
import { gzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { PACK_BYTES } from '../shared/share.js'
import type { PastAnswer } from '../types.js'
import type { Collect, PastPage } from './collect.js'
import { openPages, type Pages } from './pages.js'

const answer = (n: number, over: Partial<PastAnswer> = {}): PastAnswer => ({ agent: 's1', machine: 'b', project: 'garden', at: new Date(1_796_000_000_000 - n * 1_000).toISOString(), said: 'Paint it red?', began: '', words: `answer ${n}`, ...over })
const BEFORE = '2026-12-30T04:00:00.000Z'

function two(there: PastPage | null | Error = null, waitMs = 20) {
  const asked: unknown[] = [], read = (page: typeof there) => ({ page: vi.fn<Collect['page']>(async () => { if (page instanceof Error) throw page; return page }), close: vi.fn() })
  const mine = read({ answers: [answer(1, { machine: 'a' })], more: false }), theirs = read(there)
  const b = openPages({ collect: theirs, self: () => 'b', ask: async () => ({}), waitMs })
  const ask = vi.fn(async (machine: string, payload: { chief: { past: unknown } }, _ms: number): Promise<Record<string, unknown>> => { asked.push([machine, payload]); return b.heard(payload.chief.past) })
  return { mine, theirs, asked, ask, b, a: openPages({ collect: mine, self: () => 'a', ask: ask as never, waitMs }) as Pages }
}

describe('a page of what they answered before', () => {
  it('is read here where it lies here, and by the other computer where it lies there', async () => {
    const page = { answers: [answer(1), answer(2, { form: { question: 'Which colour?', options: [{ label: 'Red', description: '' }] } })], more: true }
    const { a, mine, theirs, asked } = two(page)
    expect(await a.page('a', { limit: 5 })).toEqual({ answers: [answer(1, { machine: 'a' })], more: false })
    expect(asked).toEqual([])
    expect(await a.page('b', { before: BEFORE, limit: 5 })).toEqual(page)
    expect(asked).toEqual([['b', { chief: { past: { before: BEFORE, limit: 5 } } }]])
    expect(mine.page).toHaveBeenCalledExactlyOnceWith({ limit: 5 })
    expect(theirs.page).toHaveBeenCalledExactlyOnceWith({ before: BEFORE, limit: 5 })
  })

  it.each([['here', 'a'], ['there', 'b']])('is asked for again while it is still being read, %s, and is none once that takes long', async (_where, machine) => {
    const page = { answers: [answer(1)], more: false }, { a, mine, theirs } = two(page, 5_000), its = machine === 'a' ? mine : theirs
    its.page.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce(page)
    expect(await a.page(machine, { limit: 5 })).toEqual(page)
    expect(its.page).toHaveBeenCalledTimes(3)
    const slow = two(null)
    slow.mine.page.mockImplementation(async () => { await new Promise((done) => { setTimeout(done, 5) }); return null })
    slow.theirs.page.mockImplementation(async () => { await new Promise((done) => { setTimeout(done, 5) }); return null })
    expect(await slow.a.page(machine, { limit: 5 })).toBeNull()
  })

  it('is none at once where the other computer does not answer, or does not know the question', async () => {
    const { a, ask } = two(null)
    for (const said of [{ error: 'BAD_REQUEST' }, { ok: false, error: 'timeout' }, { ok: true, gz: 7 }, { ok: true, gz: 'none' }, { ok: true, gz: gzipSync('[]').toString('base64') }, { ok: true, gz: gzipSync('{"answers":[{"at":7}],"more":false}').toString('base64') }]) {
      ask.mockClear().mockResolvedValueOnce(said)
      expect(await a.page('b', { limit: 5 })).toBeNull()
      expect(ask).toHaveBeenCalledOnce()
    }
    ask.mockRejectedValueOnce(new Error('gone'))
    expect(await a.page('b', { limit: 5 })).toBeNull()
  })

  it('is asked for as it is meant, or not answered', async () => {
    const { b, theirs } = two({ answers: [], more: false })
    for (const past of [undefined, null, 7, {}, { limit: 0 }, { limit: 1.5 }, { limit: 501 }, { limit: 5, before: 7 }, { limit: 5, before: 'yesterday' }]) expect(await b.heard(past)).toEqual({ ok: false, error: 'BAD_REQUEST' })
    expect(theirs.page).not.toHaveBeenCalled()
    expect(await b.heard({ limit: 500, before: BEFORE, more: 'x' })).toEqual({ ok: true, gz: expect.any(String) })
    expect(theirs.page).toHaveBeenCalledExactlyOnceWith({ limit: 500, before: BEFORE })
  })

  // Each message stands in the talk of eight answers, and the way packs that away.
  it('is given whole where it is 200 answers of one session, with what stood before each', async () => {
    const WORDS = 'gate fence beans water paint blue white wood stone door wall light garden kitchen oven table window floor roof plan'.split(' ')
    let seed = 7
    const prose = (letters: number): string => { let text = ''; while (text.length < letters) text += `${WORDS[(seed = (seed * 48_271) % 2_147_483_647) % WORDS.length]}${seed % 5 ? '' : seed % 1_000} `; return text }
    const said = Array.from({ length: 207 }, () => prose(850)), line = (from: 'agent' | 'person', text: string) => ({ from, message: 0, at: BEFORE, text })
    const answers = Array.from({ length: 200 }, (_, i) => answer(i, { said: said[i]!, words: `answer ${i}`, talk: Array.from({ length: 8 }, (_, n) => [line('agent', said[i + 7 - n]!), line('person', `answer ${i + 7 - n}`)]).flat().slice(0, -1) }))
    expect(JSON.stringify(answers).length).toBeGreaterThan(1_000_000)
    expect(await two({ answers, more: true }).a.page('b', { limit: 200 })).toEqual({ answers, more: true })
  })

  // Letters that nothing makes smaller, as a page of many short ones in many languages may be.
  it('is no longer than the relay takes, and goes on behind what is there, never in the middle of a moment', async () => {
    const any = (n: number): string => Array.from({ length: 2_500 }, (_, i) => String.fromCodePoint(0x4e00 + ((n * 7919 + i * 104_729) % 20_000))).join('')
    const answers = Array.from({ length: 60 }, (_, i) => answer(i - (i % 3), { said: any(i), words: `answer ${i}` })), { a, ask } = two({ answers, more: false })
    const page = await a.page('b', { limit: 200 })
    expect(((await ask.mock.results[0]!.value) as { gz: string }).gz.length).toBeLessThanOrEqual(PACK_BYTES)
    expect(page!.more).toBe(true)
    expect(page!.answers.length).toBeGreaterThan(5)
    expect(page!.answers).toEqual(answers.slice(0, page!.answers.length))
    expect(page!.answers.length % 3).toBe(0)
  })

  it('has the end of each talk in it, and is none where that is no talk', async () => {
    const talk = [{ from: 'agent' as const, message: 0, at: BEFORE, text: 'Paint it red?' }, { from: 'person' as const, message: 0, at: BEFORE, text: 'wait' }]
    expect(await two({ answers: [answer(1, { talk }), answer(2)], more: false }).a.page('b', { limit: 5 })).toEqual({ answers: [answer(1, { talk }), answer(2)], more: false })
    for (const wrong of ['red', [null], [{ ...talk[0], from: 'guest' }], [{ ...talk[0], message: '1' }], [{ ...talk[0], at: 7 }], [{ from: 'agent', message: 0, at: BEFORE }]]) {
      expect(await two({ answers: [answer(1, { talk: wrong as never })], more: false }).a.page('b', { limit: 5 })).toBeNull()
    }
  })

  it('ends with what reads them', () => {
    const { a, mine } = two()
    a.close()
    expect(mine.close).toHaveBeenCalledOnce()
  })
})
