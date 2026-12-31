/** The words a person says to a Muse Code that runs in a terminal of their own on Windows. */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import type { Pane, Place } from './adapter.js'
import type { Shown } from './museBox.js'
import type { BoxTerminal } from './museTerminal.js'
import { createMuseConsoleAdapter, type MuseConsoleDeps, NOT_RUN, runHelper } from './museConsole.js'
import { isAdapterRefusal } from './types.js'

const ID = '01a2c652-b9c3-7f81-9f70-746379d1199a'
const WRITTEN = 'w:134115935860000001'
const AT = Date.parse('2026-12-30T09:39:46Z')
type Row = RunningProcess & { startMarker?: string }
const muse = (over: Partial<Row> = {}): Row =>
  ({ pid: 42, ppid: 1, executable: 'muse-bin-1.5.5.exe', args: 'muse-bin-1.5.5.exe', started: AT, startMarker: 'w:133', ...over })
const place = (over: Partial<Place> = {}): Place => ({ host: 'terminal', app: 'terminal', hints: {}, pid: 42, sessionId: ID, engine: 'muse', ...over })

function setup(over: Partial<MuseConsoleDeps> = {}, answer = '{"typed":true}') {
  const run = vi.fn(async (_binary: string, _args: readonly string[], _words: string): Promise<string | null> => answer)
  const adapter = createMuseConsoleAdapter({
    platform: 'win32', binary: () => 'C:\\h\\harness-pty.exe', features: async () => ['seed', 'type'],
    record: async () => ({ pid: 42, at: AT + 500 }), stands: async () => ({ log: 'C:\\u\\session.jsonl', length: 812, written: WRITTEN, still: 5000 }), after: (_ms, then) => { then() }, processes: async () => [muse()], run, log: () => {},
    terminals: {}, madeIn: async () => undefined, process: async () => undefined, alive: () => true, now: () => 0, ...over,
  })
  const say = (words = 'fix the typo', atPrompt = () => true) => adapter.type!(adapter.paneOf(place())!, words, 'muse', atPrompt)
  return { adapter, run, say }
}

it('is a pane of a Muse on Windows, which nothing brings forward or shows', async () => {
  const { adapter } = setup()
  const pane = adapter.paneOf(place())!
  expect(pane).toEqual({ adapter: 'muse', id: `${ID} 42` })
  expect(adapter.canFocus(pane)).toBe(false)
  expect(await adapter.focus(pane)).toBe(false)
  expect(adapter.show).toBeUndefined()
  for (const other of [{ engine: 'claude' }, { pid: undefined }, { sessionId: undefined }, { sessionId: '../x' }]) expect(adapter.paneOf(place(other))).toBeUndefined()
  for (const platform of ['darwin', 'linux'] as const) expect(setup({ platform }).adapter.paneOf(place())).toBeUndefined()
})

it('hands the words to the helper on its input, with the process, its start and its program', async () => {
  const { say, run } = setup()
  expect(await say()).toBe(true)
  expect(run.mock.calls).toEqual([['C:\\h\\harness-pty.exe',
    ['type', '--pid', '42', '--start', 'w:133', '--exe', 'muse-bin-1.5.5.exe', '--id', expect.stringMatching(/^[0-9a-f]{32}$/),
      '--record', 'C:\\u\\session.jsonl', '--length', '812', '--written', WRITTEN, '--within', '20000'], 'fix the typo']])
})

// The helper takes its arguments in this order alone, and one it does not know ends it before a key: every word was lost.
it('calls the helper as the helper reads it', async () => {
  const { say, run } = setup()
  await say()
  const helper = readFileSync(new URL('../../../../pty/src/cli.rs', import.meta.url), 'utf8')
  const flags = /Some\("type"\)[\s\S]*?let flags = \[([^\]]*)\]/.exec(helper)?.[1].match(/--[a-z]+/g)
  expect(run.mock.calls[0][1].filter((arg) => arg.startsWith('--'))).toEqual(flags)
})

describe('types nothing where its record and its process do not both say it is that Muse', () => {
  it.each<[string, Partial<MuseConsoleDeps>]>([
    ['no record', { record: async () => null }],
    ['a record of another process', { record: async () => ({ pid: 43, at: AT + 500 }) }],
    ['no process', { processes: async () => [] }],
    ['another program there', { processes: async () => [muse({ executable: 'pwsh.exe', args: 'pwsh.exe' })] }],
    ['a process younger than the record', { processes: async () => [muse({ started: AT + 60_000 })] }],
    ['a process with no start', { processes: async () => [muse({ startMarker: undefined })] }],
    ['a table that was not read', { processes: async () => { throw new Error('x') } }],
    ['no helper', { binary: () => null }],
  ])('%s', async (_name, over) => {
    const { say, run } = setup(over)
    expect(await say()).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })
})

it('types nothing once its turn began or a question opened during the checks', async () => {
  const { say, run } = setup()
  expect(await say('x', () => false)).toBe('busy')
  expect(run).not.toHaveBeenCalled()
})

it('types nothing unless its own log says its turn is over', async () => {
  const works = setup({ stands: async () => 'working' })
  expect(await works.say()).toEqual(NOT_READY)
  expect(isAdapterRefusal(NOT_READY.refused)).toBe(true)
  // Before its first prompt, and after /clear, when no log says any more where it is open.
  const fresh = setup({ stands: async () => null, record: async () => null })
  expect(await fresh.say()).toEqual({ refused: 'Type the next prompt in Muse.' })
  expect(isAdapterRefusal('Type the next prompt in Muse.')).toBe(true)
  for (const { run } of [works, fresh]) expect(run).not.toHaveBeenCalled()
})

it('types nothing where more than one conversation or Muse may be meant, and says so', async () => {
  const { say, run } = setup({ record: async () => ({ pid: 42, at: AT + 500, unsure: true }) })
  expect(await say()).toEqual(NOT_READY)
  expect(run).not.toHaveBeenCalled()
})

it('says to update where the helper is older than typing, and runs nothing', async () => {
  for (const features of [async () => ['seed'], async () => null]) {
    const { say, run } = setup({ features })
    expect(await say()).toEqual({ refused: 'Update Harness to talk to Muse.' })
    expect(run).not.toHaveBeenCalled()
  }
})

it.each(['/clear', '!rm x', '@file', '#note', '? help', '  /clear', 'look at @notes', 'one\n@two'])('never hands over words Muse takes for its own command: %s', async (words) => {
  const { say, run } = setup()
  expect(await say(words)).toEqual({ refused: 'Muse takes that as a command. Type it there.' })
  expect(run).not.toHaveBeenCalled()
})

it.each(['mail a@b.c now', 'see issue #12', 'and/or', 'run /help now', 'is it ok?'])('takes the same signs inside the words as words: %s', async (words) => {
  expect(await setup().say(words)).toBe(true)
})

const NOT_READY = { refused: 'Muse is not ready. Type it there.' }
const MAYBE = { refused: 'It may be in already. Check it in Muse.' }

// Muse writes the last of a turn about half a second after its Stop, and a queued prompt starts in that very gap.
it('waits until its log has stood still for a second, and types nothing where it does not', async () => {
  const waits: number[] = []
  const at = (...looks: (number | 'working')[]) => setup({ after: (ms, then) => { waits.push(ms); then() },
    stands: async () => {
      const still = looks.length > 1 ? looks.shift()! : looks[0]
      return still === 'working' ? still : { log: 'l', length: 900 + still, written: WRITTEN, still }
    } })
  const settled = at(100, 1000)
  expect(await settled.say()).toBe(true)
  expect(waits).toEqual([900])
  // As it was at the last look.
  expect(settled.run.mock.calls[0][1]).toContain('1900')
  const queued = at(100, 'working'), grows = at(0)
  expect([await queued.say(), await grows.say()]).toEqual([NOT_READY, NOT_READY])
  expect(waits).toEqual([900, 900, 1000, 1000])
  // A clock set back waits no longer.
  await at(-60_000, 1000).say()
  expect(waits.at(-1)).toBe(1000)
  for (const { run } of [queued, grows]) expect(run).not.toHaveBeenCalled()
})

// A key types one UTF-16 unit, and an emoji has two.
it('never hands over an emoji, and says so', async () => {
  const { say, run } = setup()
  expect(await say('ship it 🚀')).toEqual({ refused: "Muse can't take an emoji here. Say it without." })
  expect(isAdapterRefusal("Muse can't take an emoji here. Say it without.")).toBe(true)
  expect(run).not.toHaveBeenCalled()
})

it('never hands the helper more than it takes, which would say nothing of what it did', async () => {
  const { say, run } = setup()
  expect(await say('ệ'.repeat(1366))).toEqual({ refused: 'Too long. Say it shorter.' })
  expect(run).not.toHaveBeenCalled()
  expect(await say('ệ'.repeat(1365))).toBe(true)
})

// The helper types an id once, so a message come twice goes in once, however far its conversation has gone on since. A held
// one, tried again at the prompt, is the same message still. Words with no id are a message each.
it('gives the helper the id of the message', async () => {
  const id = async (message?: string, over: Partial<MuseConsoleDeps> = {}, words = 'go on') => {
    const { adapter, run } = setup(over)
    await adapter.type!(adapter.paneOf(place())!, words, 'muse', () => true, undefined, message)
    return run.mock.calls[0][1][8]
  }
  const later = { stands: async () => ({ log: 'C:\\u\\session.jsonl', length: 9000, written: WRITTEN, still: 5000 }) }
  expect(await id('0a1b')).toBe(await id('0a1b', later))
  expect(new Set([await id('0a1b'), await id('2c3d'), await id(), await id()]).size).toBe(4)
  // Outside text: on the command line it is its hash.
  expect(await id('--pid 1 "')).toMatch(/^[0-9a-f]{32}$/)
})

it('says each answer of the helper in fixed words', async () => {
  const says = async (why: string) => setup({}, `{"typed":false,"why":"${why}"}`).say()
  expect(await says('working')).toEqual(NOT_READY)
  expect(await says('left')).toEqual({ refused: "It's in Muse's box. Press Enter there." })
  expect(isAdapterRefusal("It's in Muse's box. Press Enter there.")).toBe(true)
  // Half a message: Enter there would send it so.
  expect(await says('part')).toEqual({ refused: "Part of it is in Muse's box. Clear it there." })
  expect(isAdapterRefusal("Part of it is in Muse's box. Clear it there.")).toBe(true)
  expect(await says('long')).toEqual({ refused: 'Too long. Say it shorter.' })
  expect(isAdapterRefusal('Too long. Say it shorter.')).toBe(true)
  expect(await says('gone')).toEqual({ refused: 'Muse has ended. Check its terminal.' })
  for (const why of ['empty', 'late']) expect(await says(why)).toBe(false)
  for (const why of ['again', 'failed', 'unconfirmed', 'something new']) expect(await says(why)).toEqual(MAYBE)
  expect(isAdapterRefusal(MAYBE.refused)).toBe(true)
  expect(await says('busy')).toEqual({ refused: 'Muse has a draft open. Send or clear it.' })
  expect(await says('mixed')).toEqual({ refused: "It's in Muse's box, with more. Check it there." })
  expect(await says('command')).toEqual({ refused: 'Muse takes that as a command. Type it there.' })
  for (const why of ['unread', 'console']) expect(await says(why)).toEqual({ refused: "Muse's screen can't be read. Type it there." })
  for (const why of ['busy', 'mixed', 'command', 'unread', 'console']) expect(isAdapterRefusal((await says(why) as { refused: string }).refused)).toBe(true)
})

// Said as not sent, the person would send it again, and Muse would have it twice.
it('takes no answer, or one of another shape, as words that may be in', async () => {
  for (const answer of ['', 'typed', '[]', '{"typed":"yes"}', 'null']) expect(await setup({}, answer).say()).toEqual(MAYBE)
  expect(await setup({ run: async () => null }).say()).toEqual(MAYBE)
})

it('logs a refusal by its code alone', async () => {
  const lines: string[] = []
  await setup({ log: (line) => { lines.push(line) } }, '{"typed":false,"why":"unread"}').say('my own words')
  await setup({ log: (line) => { lines.push(line) } }, '{"typed":false,"why":"my own words"}').say('my own words')
  expect(lines).toEqual(['[device] muse · not typed · unread', '[device] muse · not typed · unknown'])
})

/** Programs in the helper's place, run for real: what each end of it says of the words. */
describe.skipIf(process.platform === 'win32')('running the helper', () => {
  const sh = async (script: string, words = 'xin chào') => runHelper('/bin/sh', ['-c', script], words)

  it('gives it the words on its input, and takes its line', async () => {
    expect(await sh('cat')).toBe('xin chào')
  })

  it('knows that nothing was typed where it never began, or refused how it was called', async () => {
    expect(await sh('exit 2')).toBe(NOT_RUN)
    expect(await runHelper('/no/such/helper', [], 'x')).toBe(NOT_RUN)
    expect(await setup({ run: async () => NOT_RUN }).say()).toBe(false)
  })

  it('knows nothing where it broke off: it may have typed', async () => {
    expect(await sh('exit 101')).toBeNull()
    expect(await sh('kill -9 $$')).toBeNull()
    expect(await setup({ run: async () => null }).say()).toEqual(MAYBE)
  })
})

/** macOS and Linux: in a terminal that made Muse's own tty, shows us its screen and takes a paste (museTerminal.ts). */
describe('in kitty and WezTerm', () => {
  const IDLE = JSON.parse(readFileSync(new URL('../../../../pty/tests/muse-screens/idle-after-turn.json', import.meta.url), 'utf8')) as Shown
  const holding = (text: string): Shown => ({ ...IDLE, rows: IDLE.rows.map((row, at) => at === IDLE.cursor.row ? `❯ ${text}` : row),
    cursor: { ...IDLE.cursor, column: 2 + text.length } })
  const PANE: Pane = { adapter: 'kitty', id: 'pid:40@unix:/tmp/kitty' }
  const FOUND = { pid: 42, tty: 'pts/1', window: 40, makers: [39] }
  const FRONT = { tty: '/dev/pts/1', pgid: 42, tpgid: 42, start: 'ps:1' }
  const LOG = { log: '/u/session.jsonl', length: 812, written: WRITTEN, still: 5000 }

  function terminal(over: Partial<MuseConsoleDeps> = {}, its: Partial<BoxTerminal> = {}) {
    const keys: string[] = [], lines: string[] = []
    let shown = IDLE, clock = 0
    const kitty: BoxTerminal = {
      dialogPanes: async (found) => new Map(found.map(({ pid }) => [pid, PANE])),
      boxScreen: async () => shown,
      async paste(_pane, words, still) { if (!still()) return false; keys.push(words); shown = holding(words); return true },
      async enter(_pane, still) { if (!still()) return false; keys.push('ENTER'); shown = IDLE; return true },
      ...its,
    }
    const adapter = createMuseConsoleAdapter({
      platform: 'linux', binary: () => { throw new Error('no helper here') }, features: async () => null, run: async () => null,
      record: async () => ({ pid: 42, at: AT + 500 }), stands: async () => LOG, after: (ms, then) => { clock += ms; then() }, now: () => clock,
      processes: async () => [muse({ executable: '/u/muse', args: '/u/muse' })], log: (line) => { lines.push(line) },
      terminals: { kitty }, madeIn: async () => ({ host: 'kitty', found: FOUND }), process: async () => FRONT, alive: () => true, ...over,
    })
    const say = (words = 'fix the typo', message?: string) =>
      adapter.type!(adapter.paneOf(place({ ptyOwner: 'kitty' }))!, words, 'muse', () => true, undefined, message)
    return { adapter, keys, lines, say }
  }

  it('is a pane only where one of them made its terminal', () => {
    const { adapter } = terminal()
    expect(adapter.paneOf(place({ ptyOwner: 'kitty' }))).toEqual({ adapter: 'muse', id: `${ID} 42` })
    for (const ptyOwner of [undefined, null, 'terminal', 'tmux', 'constructor']) expect(adapter.paneOf(place({ ptyOwner }))).toBeUndefined()
  })

  it('pastes the words and presses Enter, once a message, and one message at a time', async () => {
    const { say, keys, lines } = terminal()
    expect(await say('fix the typo', 'm1')).toBe(true)
    expect(keys).toEqual(['fix the typo', 'ENTER'])
    expect(await say('fix the typo', 'm1')).toEqual(MAYBE)
    expect(lines).toEqual(['[device] muse · not typed · again'])
    const both = await Promise.all([say('one', 'm2'), say('two', 'm3')])
    expect(both).toEqual([true, 'busy'])
    expect(keys.slice(2)).toEqual(['one', 'ENTER'])
  })

  it('pastes words of several lines as one, with nothing unseen in them, and takes empty ones for none', async () => {
    const { say, keys } = terminal()
    expect(await say('  look at this:\r\n\tthe\u00ad notes\u200b,\n\nthen go on\n')).toBe(true)
    expect(keys).toEqual(['look at this: the notes, then go on', 'ENTER'])
    for (const none of ['', '  \n ', '\u200b']) expect(await say(none)).toBe(false)
    expect(await say('\u200b/clear')).toEqual({ refused: 'Muse takes that as a command. Type it there.' })
    expect(keys).toHaveLength(2)
  })

  it('asks once more for a process that was not read, as a busy computer may not say', async () => {
    let asked = 0
    const { say, keys } = terminal({ process: async () => (++asked % 2 === 0 || asked === 1 ? FRONT : undefined) })
    expect(await say()).toBe(true)
    expect(keys).toEqual(['fix the typo', 'ENTER'])
  })

  it('knows a message again among the last two hundred', async () => {
    const { say } = terminal()
    for (let n = 0; n < 201; n++) expect(await say('x', `m${n}`)).toBe(true)
    expect([await say('x', 'm200'), await say('x', 'm0')]).toEqual([MAYBE, true])
  })

  const UNSEEN = { refused: "Muse's screen can't be read. Type it there." }
  it.each<[string, Partial<MuseConsoleDeps>, Partial<BoxTerminal>, unknown]>([
    ['its terminal was not made by either now', { madeIn: async () => undefined }, {}, UNSEEN],
    ['another host made it', { madeIn: async () => ({ host: 'tmux', found: FOUND }) }, {}, UNSEEN],
    ['the terminal has no pane for it', {}, { dialogPanes: async () => new Map([[42, 'no socket']]) }, UNSEEN],
    ['the terminal lists nothing', {}, { dialogPanes: async () => new Map() }, UNSEEN],
    ['a shell or an editor is in front in its terminal', { process: async () => ({ ...FRONT, tpgid: 77 }) }, {}, NOT_READY],
    ['its process has no terminal', { process: async () => undefined }, {}, false],
    ['its pane is found by another terminal than its own', { madeIn: async () => ({ host: 'kitty', found: { ...FOUND, tty: 'pts/9' } }) }, {}, UNSEEN],
    ['its start is not known', { process: async () => ({ tty: '/dev/pts/1', pgid: 42, tpgid: 42 }) }, {}, false],
    ['its terminal cannot be asked', { madeIn: async () => { throw new Error('x') } }, {}, false],
  ])('types nothing where %s', async (_where, over, its, answer) => {
    const { say, keys } = terminal(over, its)
    expect(await say()).toEqual(answer)
    expect(keys).toEqual([])
  })

  it.each<[string, () => Partial<MuseConsoleDeps>, unknown]>([
    ['its process ended', () => { let asked = 0; return { process: async () => ++asked === 1 ? FRONT : undefined, alive: () => false } }, { refused: 'Muse has ended. Check its terminal.' }],
    // A busy computer's `ps` runs out of time: no word that Muse ended.
    ['its process runs and cannot be read', () => { let asked = 0; return { process: async () => ++asked === 1 ? FRONT : undefined } }, NOT_READY],
    ['another process has its number', () => { let asked = 0; return { process: async () => ({ ...FRONT, start: `ps:${++asked}` }) } }, { refused: 'Muse has ended. Check its terminal.' }],
    ['it has another terminal', () => { let asked = 0; return { process: async () => ({ ...FRONT, tty: `/dev/pts/${++asked}` }) } }, { refused: 'Muse has ended. Check its terminal.' }],
    ['its log grew', () => { let length = 812; return { stands: async () => ({ ...LOG, length: length++ }) } }, NOT_READY],
    ['its log was written anew', () => { let n = 0; return { stands: async () => ({ ...LOG, written: `w:${n++}` }) } }, NOT_READY],
    ['its log is another', () => { let n = 0; return { stands: async () => ({ ...LOG, log: `/u/${n++}.jsonl` }) } }, NOT_READY],
    ['its log does not stand still', () => { let n = 0; return { stands: async () => ({ ...LOG, still: n++ === 0 ? 5000 : 10 }) } }, NOT_READY],
    ['a turn began', () => { let n = 0; return { stands: async () => n++ === 0 ? LOG : 'working' } }, NOT_READY],
    ['its log is gone', () => { let n = 0; return { stands: async () => n++ === 0 ? LOG : null } }, NOT_READY],
  ])('types nothing once %s during the checks', async (_what, over, answer) => {
    const { say, keys } = terminal(over())
    expect(await say()).toEqual(answer)
    expect(keys).toEqual([])
  })

  // What broke off after the paste may have it in: never told as not typed, which would be said again.
  it('says it may be in where the terminal broke off once the words were given', async () => {
    const { say, lines } = terminal({}, { paste: async () => { throw new Error('/private/path') } })
    expect(await say()).toEqual(MAYBE)
    expect(lines.join()).not.toContain('private')
  })
})

// Before its first prompt a Muse on Windows is listed by its process (museOpen.ts unpromptedId): no record, no log. The
// helper is told so, and takes Muse's welcome alone above the box for its rest.
describe('a Muse never prompted', () => {
  const unprompted = `process:42:${AT}`
  const sayTo = (over: Partial<MuseConsoleDeps> = {}) => {
    const record = vi.fn(async () => null), stands = vi.fn(async () => null)
    const { adapter, run } = setup({ record, stands, ...over })
    const pane = adapter.paneOf(place({ sessionId: unprompted }))!
    return { pane, run, record, stands, say: () => adapter.type!(pane, 'fix the typo', 'muse', () => true) }
  }

  it('is a pane by its process, and the helper reads its welcome in place of a record', async () => {
    const { pane, run, record, stands, say } = sayTo()
    expect(pane).toEqual({ adapter: 'muse', id: `${unprompted} 42` })
    expect(await say()).toBe(true)
    expect(run.mock.calls).toEqual([['C:\\h\\harness-pty.exe',
      ['type', '--pid', '42', '--start', 'w:133', '--exe', 'muse-bin-1.5.5.exe', '--id', expect.stringMatching(/^[0-9a-f]{32}$/),
        '--fresh', '--within', '20000'], 'fix the typo']])
    expect([record.mock.calls, stands.mock.calls]).toEqual([[], []])
    // As the helper reads it: --fresh in place of the record's three.
    const helper = readFileSync(new URL('../../../../pty/src/cli.rs', import.meta.url), 'utf8')
    expect(helper).toContain('given[8] == "--fresh"')
  })

  it.each<[string, Row[]]>([
    ['no process', []],
    ['another process with its pid', [muse({ started: AT + 1 })]],
    ['another program there', [muse({ executable: 'pwsh.exe', args: 'pwsh.exe' })]],
    ['a process with no start', [muse({ startMarker: undefined })]],
  ])('types nothing where its process is not that one: %s', async (_name, rows) => {
    const { say, run } = sayTo({ processes: async () => rows })
    expect(await say()).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('is no pane of another pid than its own', () => {
    const { adapter } = setup()
    expect(adapter.paneOf(place({ sessionId: `process:43:${AT}` }))).toBeUndefined()
  })
})
