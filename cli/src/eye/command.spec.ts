/**
 * `harness eye`: the command's words, its caller, and how it reads the devices' answers. The devices are fakes: a
 * stream that plays NDJSON lines and an ask that answers once. The module's side is cable/eye/eye.spec.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { askDevices, StreamRefusal, streamDevices } from '../devices/listenerClient.js'
import { EYE_ID, EYE_WHY } from '../cable/eye/eyeWire.js'
import { NAMED_ANOTHER, UNPROVEN } from '../lib/callerPane.js'
import { EYE_USAGE, runEye, type EyeCommandDeps } from './command.js'

/** The pane the command proved from its parents, nearest first. */
const PANE = { pane: '%7', ancestors: [9001, 4242, 1] }
const PATH = '/data/eye/0123456789abcdef0123456789abcdef/look.jpg'

/** What the fake stream does: the chunks it hands on (strings, each its own chunk), or a refusal before it opens. */
type Play = { chunks: string[] } | { refused: StreamRefusal } | { hang: true }

const lines = (...values: unknown[]) => values.map((value) => `${JSON.stringify(value)}\n`)

async function eye(words: string[], play: Play = { chunks: [] }, answer: Awaited<ReturnType<typeof askDevices>> = { done: 0 },
  deps: Partial<EyeCommandDeps> = {}) {
  const out: string[] = []
  const err: string[] = []
  const stream = vi.fn(async (_dataDir: string, _message: { type: string }, chunk: (data: Buffer) => void,
    options: Parameters<typeof streamDevices>[3]) => {
    if ('refused' in play) {
      options.refused?.(play.refused)
      return false
    }
    if ('hang' in play) {
      await new Promise<void>((resolve) => options.signal.addEventListener('abort', () => resolve(), { once: true }))
      return true
    }
    for (const data of play.chunks) chunk(Buffer.from(data))
    return true
  })
  const ask = vi.fn(async () => answer)
  const code = await runEye(words, {
    dataDir: '/nowhere', env: {}, pane: async () => PANE,
    out: (line) => { out.push(line) }, err: (line) => { err.push(line) },
    stream: stream as unknown as typeof streamDevices, ask: ask as unknown as typeof askDevices,
    ...deps,
  })
  const sent = [...stream.mock.calls, ...ask.mock.calls].map((call) => (call as unknown[])[1] as Record<string, unknown>)
  return { code, out, err, sent, stream, ask }
}

afterEach(() => { vi.useRealTimers() })

describe('harness eye', () => {
  it('look prints status lines to stderr and the bare path alone on stdout, exit 0', async () => {
    const played = lines({ line: 'queued', ahead: 1, current: 'Builder08', kind: 'look' }, { line: 'capturing' }, { done: 0, path: PATH })
    // A line split across chunks, and two lines in one, read the same.
    const joined = played.join('')
    const chunks = [joined.slice(0, 10), joined.slice(10, 80), joined.slice(80)]
    const run = await eye(['look'], { chunks })
    expect(run.err).toEqual(['2nd in line · Builder08 is looking', 'looking…', EYE_WHY.deleted])
    expect(run.out).toEqual([PATH])
    expect(run.code).toBe(0)
    expect(run.sent[0]).toMatchObject({ type: 'eyeAsk', kind: 'look' })
    expect(run.sent[0]).not.toHaveProperty('secs')
  })

  it('a listen says is listening for the one ahead and listening… at its turn', async () => {
    const wav = '/data/eye/0123456789abcdef0123456789abcdef/listen.wav'
    const run = await eye(['listen', '5'], { chunks: lines({ line: 'queued', ahead: 0, current: 'Builder08', kind: 'listen' },
      { line: 'capturing' }, { done: 0, path: wav }) })
    expect(run).toMatchObject({ code: 0, out: [wav], err: ['1st in line · Builder08 is listening', 'listening…', EYE_WHY.deleted] })
  })

  it('each done code is the exit code and its why the last stdout line', async () => {
    for (const [done, why] of [[4, EYE_WHY.dark], [4, EYE_WHY.off], [5, EYE_WHY.noEye], [6, EYE_WHY.asked], [6, EYE_WHY.noTurn]] as const) {
      const run = await eye(['look'], { chunks: lines({ line: 'capturing' }, { done, why }) })
      expect(run, why).toMatchObject({ code: done, out: [why], err: ['looking…'] })
    }
  })

  it('a done line the command does not know is no answer: 5, and nothing of it printed', async () => {
    for (const done of [{ done: 3, why: '\u001b]0;pwned\u0007' }, { done: 3, why: 'denied on the Eye' }, { done: 3, why: EYE_WHY.noTurn },
      { done: 1, why: EYE_WHY.dark }, { done: 0, path: 'relative/look.jpg' },
      // A line of the module's with another line's code: the module pairs each line with its own (EYE_WHY_EXIT).
      { done: 4, why: EYE_WHY.update }, { done: 6, why: EYE_WHY.dark }, { done: 4, why: EYE_WHY.deleted },
      { done: 0, path: '/data/eye/x\n/look.jpg' }, { done: 0 }]) {
      const run = await eye(['look'], { chunks: lines(done) })
      expect(run, JSON.stringify(done)).toMatchObject({ code: 5, out: [EYE_WHY.noEye], err: [] })
    }
    // Nor a status line, nor a line past the bound.
    const odd = await eye(['look'], { chunks: [...lines({ line: 'queued', ahead: 1, current: 'B\u001b[2J', kind: 'look' },
      { line: 'queued', ahead: -1, current: 'B', kind: 'look' }, { line: 'queued', ahead: 1, current: 'B' },
      { line: 'queued', ahead: 1, current: 'B', kind: 'watch' }, { line: 'waiting' }, { line: 'allowed' }, { line: 'allow' },
      'not json\n'), 'x'.repeat(5000), ...lines({ done: 0, path: PATH })] })
    expect(odd).toMatchObject({ code: 5, out: [EYE_WHY.noEye], err: [] })
  })

  it('409 is 6, 404 is \'Update Harness.\' (5), no listener and a stream with no done line are 5', async () => {
    expect(await eye(['look'], { refused: 409 })).toMatchObject({ code: 6, out: [EYE_WHY.lineFull] })
    expect(await eye(['look'], { refused: 429 })).toMatchObject({ code: 6, out: [EYE_WHY.lineFull] })
    expect(await eye(['look'], { refused: 404 })).toMatchObject({ code: 5, out: [EYE_WHY.update] })
    for (const refused of ['no listener', 'unproven', 'timeout', 'error', 500] as const) {
      expect(await eye(['look'], { refused }), String(refused)).toMatchObject({ code: 5, out: [EYE_WHY.noEye] })
    }
    expect(await eye(['look'], { chunks: lines({ line: 'capturing' }) })).toMatchObject({ code: 5, out: [EYE_WHY.noEye] })
  })

  it('any other word or flag is usage (2) and sends nothing', async () => {
    for (const words of [['allow'], ['on'], ['look', '--allow'], ['look', '--on'], ['look', 'allow'], ['show'], [], ['look', '-y'],
      ['listen'], ['listen', '5', '5'], ['show', 'a', 'b'], ['show', '-5 V'], ['show', '--', 'a', 'b'],
      ['show', '-x', '--', 'a']]) {
      const run = await eye(words)
      expect(run.code, words.join(' ')).toBe(2)
      expect(run.err).toEqual([EYE_USAGE])
      expect(run.out).toEqual([])
      expect(run.stream).not.toHaveBeenCalled()
      expect(run.ask).not.toHaveBeenCalled()
    }
  })

  it('--help and -h print the usage and exit 0', async () => {
    for (const words of [['--help'], ['look', '-h']]) {
      const run = await eye(words)
      expect(run, words.join(' ')).toMatchObject({ code: 0, out: [EYE_USAGE] })
      expect(run.stream).not.toHaveBeenCalled()
    }
  })

  it('listen takes 5 and 5s, and refuses 0, 31 and abc with 2', async () => {
    for (const word of ['5', '5s']) {
      const run = await eye(['listen', word], { chunks: lines({ done: 0, path: '/data/eye/0123456789abcdef0123456789abcdef/listen.wav' }) })
      expect(run.code, word).toBe(0)
      expect(run.sent[0]).toMatchObject({ type: 'eyeAsk', kind: 'listen', secs: 5 })
    }
    for (const word of ['0', '31', 'abc']) expect((await eye(['listen', word])).code, word).toBe(2)
  })

  it('with no pane it exits 5 \'Run it in a Harness agent.\' and sends nothing', async () => {
    for (const caller of [{}, { pane: '%7' }]) {
      for (const words of [['look'], ['listen', '5'], ['show', 'hi']]) {
        const run = await eye(words, { chunks: [] }, { done: 0 }, { pane: async () => caller })
        expect(run, `${JSON.stringify(caller)} ${words.join(' ')}`).toMatchObject({ code: 5, out: [EYE_WHY.notAgent] })
        expect(run.stream).not.toHaveBeenCalled()
        expect(run.ask).not.toHaveBeenCalled()
      }
    }
  })

  it('a pane the module would refuse is no agent: exit 5 \'Run it in a Harness agent.\', and nothing is sent', async () => {
    // Windows takes the pane HARNESS_PANE names, held to its parents: one set by hand may have no pane's shape.
    const callers = [
      ...['foo', '%x', '%1234567890', 'p1:%', `p1-${'v'.repeat(33)}:%1`].map((pane) => ({ pane, ancestors: [9001, 1] })),
      { pane: '%7', ancestors: [] },
      { pane: '%7', ancestors: [9001, 0] },
    ]
    for (const caller of callers) {
      for (const words of [['look'], ['show', 'hi']]) {
        const run = await eye(words, { chunks: lines({ done: 0, path: PATH }) }, { done: 0 }, { pane: async () => caller })
        expect(run, `${JSON.stringify(caller)} ${words.join(' ')}`).toMatchObject({ code: 5, out: [EYE_WHY.notAgent] })
        expect(run.stream).not.toHaveBeenCalled()
        expect(run.ask).not.toHaveBeenCalled()
      }
    }
  })

  it('a pane that can\'t be proven exits 5 with the proof\'s own words, as harness browser does, and sends nothing', async () => {
    // UNPROVEN: Codex's sandbox refuses ps and the tmux socket. NAMED_ANOTHER: a TMUX_PANE naming another pane.
    for (const refused of [UNPROVEN, NAMED_ANOTHER]) {
      for (const words of [['look'], ['listen', '5'], ['show', 'hi']]) {
        const run = await eye(words, { chunks: [] }, { done: 0 }, { pane: async () => ({ refused }) })
        expect(run, `${refused} ${words.join(' ')}`).toMatchObject({ code: 5, out: [refused], err: [] })
        expect(run.out).not.toContain(EYE_WHY.notAgent)
        expect(run.stream).not.toHaveBeenCalled()
        expect(run.ask).not.toHaveBeenCalled()
      }
    }
  })

  it('a chain of 40 parents sends the nearest 32', async () => {
    const ancestors = Array.from({ length: 40 }, (_, i) => 1000 + i)
    for (const words of [['look'], ['show', 'hi']]) {
      const run = await eye(words, { chunks: [] }, { done: 0 }, { pane: async () => ({ pane: '%7', ancestors }) })
      expect(run.sent[0]?.ancestors, words.join(' ')).toEqual(ancestors.slice(0, 32))
    }
  })

  it('the module\'s guest and unnamed whys are printed as they come, exit 5', async () => {
    for (const why of [EYE_WHY.guest, EYE_WHY.unnamed]) {
      expect(await eye(['look'], { chunks: lines({ done: 5, why }) }), why).toMatchObject({ code: 5, out: [why] })
      expect(await eye(['show', 'hi'], undefined, { done: 5, why }), why).toMatchObject({ code: 5, out: [why] })
    }
  })

  it('show answers shown (0), sends 61 characters cut to 60 and é or a newline as ?, refuses an empty text (2), and passes 6 on', async () => {
    const shown = await eye(['show', 'flashed ✓'])
    expect(shown).toMatchObject({ code: 0, out: ['shown'], err: [] })
    expect(shown.sent).toEqual([{ type: 'eyeShow', text: 'flashed ✓', ...PANE }])
    expect((await eye(['show', 'x'.repeat(61)])).sent[0]?.text).toBe('x'.repeat(60))
    expect((await eye(['show', 'café\nok'])).sent[0]?.text).toBe('caf??ok')
    expect((await eye(['show', ''])).code).toBe(2)
    expect(await eye(['show', 'hi'], undefined, { done: 6, why: EYE_WHY.busy })).toMatchObject({ code: 6, out: [EYE_WHY.busy] })
    expect(await eye(['show', 'hi'], undefined, { done: 5, why: EYE_WHY.noEye })).toMatchObject({ code: 5, out: [EYE_WHY.noEye] })
    expect(await eye(['show', 'hi'], undefined, 404)).toMatchObject({ code: 5, out: [EYE_WHY.update] })
    expect(await eye(['show', 'hi'], undefined, 429)).toMatchObject({ code: 6, out: [EYE_WHY.busy] })
    expect(await eye(['show', 'hi'], undefined, null)).toMatchObject({ code: 5, out: [EYE_WHY.noEye] })
    expect(await eye(['show', 'hi'], undefined, { done: 0, path: PATH, why: 'x' })).toMatchObject({ code: 0, out: ['shown'] })
    expect(await eye(['show', 'hi'], undefined, { done: 6, why: 'rm -rf' })).toMatchObject({ code: 5, out: [EYE_WHY.noEye] })
  })

  it('-- ends the flags: show -- "-5 V" sends -5 V, and --help after it is the text', async () => {
    expect((await eye(['show', '--', '-5 V'])).sent).toEqual([{ type: 'eyeShow', text: '-5 V', ...PANE }])
    expect((await eye(['show', '--', '--help'])).sent[0]?.text).toBe('--help')
  })

  it('a path with spaces is printed whole', async () => {
    const path = '/Users/me/Library/Application Support/Harness/eye/0123456789abcdef0123456789abcdef/look.jpg'
    expect(await eye(['look'], { chunks: lines({ done: 0, path }) })).toMatchObject({ code: 0, out: [path] })
  })

  it('each run sends a new 32-hex key, its pane and parents, and nothing else of its environment', async () => {
    const env = { HOME: '/home/me', SECRET: 'x', CLAUDE_CODE_SESSION_ID: 's', CODEX_THREAD_ID: 't' }
    const first = await eye(['look'], { chunks: [] }, undefined, { env })
    const second = await eye(['listen', '3'], { chunks: [] }, undefined, { env })
    const shown = await eye(['show', 'hi'], undefined, undefined, { env })
    expect(first.sent[0]).toEqual({ type: 'eyeAsk', key: expect.stringMatching(EYE_ID), kind: 'look', pane: '%7', ancestors: [9001, 4242, 1] })
    expect(second.sent[0]).toEqual({ type: 'eyeAsk', key: expect.stringMatching(EYE_ID), kind: 'listen', secs: 3, pane: '%7', ancestors: [9001, 4242, 1] })
    expect(shown.sent[0]).toEqual({ type: 'eyeShow', text: 'hi', pane: '%7', ancestors: [9001, 4242, 1] })
    expect(first.sent[0]?.key).not.toBe(second.sent[0]?.key)
  })

  it('past 420 s it aborts its stream and exits 5', async () => {
    vi.useFakeTimers()
    const run = eye(['look'], { hang: true })
    await vi.advanceTimersByTimeAsync(419_999)
    let settled = false
    void run.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await run).toMatchObject({ code: 5, out: [EYE_WHY.noEye] })
  })
})
