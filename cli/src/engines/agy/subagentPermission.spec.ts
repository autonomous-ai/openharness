/** A sub-agent's permission on agy's main screen (#6056), read off real screens of 1.6.3 (`__fixtures__/subagent-*`). */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { legacyScreen } from '../../lib/legacyScreen.js'
import { QuestionWatcher, questionRequestId } from '../../lib/questionController.js'
import { locateAgySubagentPermission } from './subagentPermission.js'
import type { RegisteredSession } from '../../lib/registry.js'

const fixture = (name: string): string => {
  const [, what, size] = /^(.*)-(\d+x\d+)$/.exec(name)!
  return readFileSync(new URL(`./__fixtures__/subagent-${what}-1.6.3-${size}.txt`, import.meta.url), 'utf8')
}
// The mask itself, and how much text it was given.
const masked = vi.hoisted(() => ({ characters: 0 }))
vi.mock('../../lib/secretMask.js', async (original) => {
  const real = await original<typeof import('../../lib/secretMask.js')>()
  return { ...real, maskSecrets: (text: string) => { masked.characters += text.length; return real.maskSecrets(text) } }
})

/** [capture]'s card holding [held] instead of its command. */
const redrawn = (capture: string, held: string[]): string => {
  const rows = capture.split('\n'), at = rows.findIndex((row) => row.includes('┃') && row.includes('echo hi'))
  expect(at).toBeGreaterThan(0)
  rows.splice(at, 1, ...held.map((row) => ` ┃ ${row}`))
  return rows.join('\n')
}
const read = (name: string) => legacyScreen('agy', fixture(name))
const asked = (name: string) => {
  const { question } = read(name)
  if (question?.kind !== 'question') throw new Error(`${name}: no question read`)
  return question
}

describe('an agy whose sub-agent waits for a permission', () => {
  it.each(['permission-110x32', 'permission-60x24', 'permission-42x18', 'permission-80x12', 'permission-30x24', 'permission-24x24', 'permission-draft-110x32', 'permission-messaged-110x32',
    // The person's own status line: under agy's row, or in place of it, where the tray alone says it waits.
    'permission-stacked-statusline-110x32', 'permission-custom-statusline-110x32', 'permission-custom-statusline-draft-110x32'])(
    '%s needs the person: it names who asks and for what, and is answered on the computer alone', (name) => {
      expect(asked(name)).toMatchObject({ permission: true, multi: false, typeRow: null, question: 'self: Reader needs approval for Bash: echo hi' })
      expect(asked(name).rows).toEqual([{ number: '1', label: 'Approve or deny', checked: false, onComputer: true }])
    })

  it('a command on several rows is whole, so what it ends with is seen', () => {
    expect(asked('permission-long-110x32').question).toMatch(/: for f in alpha .* rho sigma tau upsilon; do .* && git push origin main$/)
  })

  it('a key the card broke over its rows leaves no part of it in the words', () => {
    expect(fixture('permission-key-60x30')).toContain('sk-ant-api03-')
    expect(asked('permission-key-60x30').question).toBe('self: Reader needs approval for Bash: curl -H …')
  })

  // Made from the capture: agy starts a run longer than a row on a row of its own, and breaks it at the row's end.
  const HEX = '3f9a1c7e5b2d8f60'.repeat(8), AWS = 'k9Fz2QwL7bXt4RmV8cHs' + '3NdJ/yGp1TuA5eKo0ZiB'
  it.each([
    ['its scheme word alone on the row above', HEX, ['curl -H Bearer', HEX.slice(0, 104), `${HEX.slice(104)} https://example.com`]],
    ['the same over three rows', HEX, ['curl -H Bearer', HEX.slice(0, 56), HEX.slice(56, 112), `${HEX.slice(112)} https://example.com`]],
    ['its end at a row\'s end, and the next word after it', AWS, [`AWS_SECRET_ACCESS_KEY=${AWS.slice(0, 20)}`, AWS.slice(20), 'aws s3 ls']],
    ['its first line broken after the dashes', HEX, ['echo "-----', `BEGIN PRIVATE KEY----- ${HEX.slice(0, 64)}`, `${HEX.slice(64)} -----END PRIVATE KEY-----"`]],
    ['its first line broken inside the dashes, over more rows', HEX, ['echo "--', '---BEGIN RSA', 'PRIVATE KEY-----', HEX.slice(0, 64), `${HEX.slice(64)} -----END RSA PRIVATE KEY-----"`]],
  ])('a key with %s: no part of it shows', (_where, key, held) => {
    const card = redrawn(fixture('permission-110x32'), held)
    const { question } = legacyScreen('agy', card)
    const words = question?.kind === 'question' ? question.question : ''
    expect(words).toContain('self: Reader needs approval for Bash: ')
    expect(Array.from({ length: key.length - 7 }, (_, at) => key.slice(at, at + 8)).filter((part) => words.includes(part))).toEqual([])
  })

  it('a run too long to be looked at whole is not shown', () => {
    const { question } = legacyScreen('agy', redrawn(fixture('permission-110x32'), ['echo', ...Array<string>(30).fill('ab'.repeat(50))]))
    expect(question).toMatchObject({ question: 'self: Reader needs approval for Bash: …' })
  })

  // The core reads this every 1.5 s while agy works, so what is looked at grows with the card, never with its square.
  it.each([
    ['words', 'read the file named here and then '.repeat(6).slice(0, 199)],
    ['one run', 'ab'.repeat(100)],
    ['rows that end on a hyphen', `${'read the file named here and then '.repeat(6).slice(0, 197)} -`],
  ])('a long card costs little to read: %s', (_what, row) => {
    const held = Array<string>(150).fill(row), card = redrawn(fixture('permission-110x32'), held)
    masked.characters = 0
    locateAgySubagentPermission(card)
    expect(masked.characters).toBeGreaterThan(0)
    expect(masked.characters).toBeLessThan(20 * held.join(' ').length)
  })

  it('a card that can\'t be read is told all the same', () => {
    const cardless = fixture('permission-110x32').split('\n').filter((row) => !row.includes('┃')).join('\n')
    const { question } = legacyScreen('agy', cardless)
    expect(question).toMatchObject({ question: 'A sub-agent needs your approval', rows: [{ onComputer: true }] })
  })

  it('the main agent\'s own question goes first', () => {
    const { question } = read('main-question-110x40')
    expect(question).toMatchObject({ question: 'Which colour?', rows: [{ label: 'Red' }, { label: 'Green' }] })
    expect(question).not.toHaveProperty('partial')
  })

  it('no message is typed while it waits', () => {
    expect(read('permission-110x32')).toMatchObject({ messageHold: 'permission_open', teamHold: 'team_waiting_user' })
  })

  it('is one request while it is redrawn, drafted under or a message goes in, and the next one is another', () => {
    const id = (name: string) => questionRequestId('s', asked(name), '1|a')
    expect(id('permission-draft-110x32')).toBe(id('permission-110x32'))
    expect(id('permission-messaged-110x32')).toBe(id('permission-110x32'))
    expect(asked('permission-two-110x40').question).toContain('echo one')
    expect(asked('permission-second-110x40').question).toContain('echo two')
    expect(id('permission-second-110x40')).not.toBe(id('permission-two-110x40'))
  })

  it.each(['permission-opened-110x32', 'permission-opened-80x24', 'permission-opened-42x18'])('%s, by the person: open still and not asked anew', (name) => {
    expect(asked(name).partial).toBe(true)
  })

  it('opened over a status line of the person\'s own, it is open still', () => {
    const own = fixture('permission-opened-80x24').replace(/[^\n]*⚑[^\n]*/, 'my own line')
    expect(own).toContain('my own line')
    expect(legacyScreen('agy', own).question).toMatchObject({ partial: true })
  })
})

describe('an agy whose sub-agent waits for nobody', () => {
  it.each(['approved-110x32', 'denied-110x32', 'killed-110x32', 'quoted-110x40', 'approved-custom-statusline-110x32'])('%s asks nothing', (name) => {
    expect(read(name)).toMatchObject({ question: null, messageHold: null })
  })

  it('denied on the sub-agent\'s own screen, it asks nothing there', () => {
    expect(read('opened-denied-110x32').question).toBeNull()
  })

  it('a role that names the state is no wait', () => {
    const named = fixture('permission-custom-statusline-110x32').replace(/Agent\(self: Reader\)(.*?)Blocked/, 'Agent(self: x  Blocked · Bash)$1Thinking')
    expect(named).toContain('Thinking')
    expect(legacyScreen('agy', named).question).toBeNull()
  })
})

describe('told by the watcher', () => {
  const POLL_MS = 1_500
  const watched = () => {
    vi.useFakeTimers()
    const session = { agentId: 'a1', sessionId: 's1', engine: 'agy', active: true, boundAt: 1 } as unknown as RegisteredSession
    const pane = { name: 'approved-110x32' }, asks: string[] = [], onQuestionGone = vi.fn()
    const watcher = new QuestionWatcher({ getSession: () => session, capture: async () => fixture(pane.name), hasDevice: () => true,
      readPane: async (_session, capture) => { const { question, dialog } = legacyScreen('agy', capture); return { question, dialog } },
      onQuestion: (_session, _request, questions) => { asks.push(`${questions[0].q} [${questions[0].options.join(', ')}]`) }, onQuestionGone })
    const shows = async (name: string) => { pane.name = name; await vi.advanceTimersByTimeAsync(POLL_MS * 3) }
    return { watcher, asks, onQuestionGone, shows }
  }
  afterEach(() => { vi.useRealTimers() })

  it('once for each request, through a draft, a message and Alt+J, and gone once answered', async () => {
    const { watcher, asks, onQuestionGone, shows } = watched()
    watcher.start('s1')
    await shows('approved-110x32')
    for (const name of ['permission-110x32', 'permission-draft-110x32', 'permission-messaged-110x32', 'permission-opened-80x24', 'permission-110x32']) await shows(name)
    expect(asks).toEqual(['self: Reader needs approval for Bash: echo hi [Approve or deny (answer on the computer)]'])
    expect(onQuestionGone).not.toHaveBeenCalled()
    await shows('approved-110x32')
    expect(onQuestionGone).toHaveBeenCalledOnce()
    await shows('permission-two-110x40')
    await shows('permission-second-110x40')
    expect(asks.map((ask) => /echo \w+/.exec(ask)![0])).toEqual(['echo hi', 'echo one', 'echo two'])
    watcher.stopAll()
  })

  // Today's idle check (core/turns/agyBackstop.ts) can close the main agent's turn while its sub-agent waits.
  it('stays open when the turn ends under it, and is gone once answered later', async () => {
    const { watcher, asks, onQuestionGone, shows } = watched()
    watcher.start('s1')
    await shows('approved-110x32')
    await shows('permission-110x32')
    watcher.linger('s1', 'turn')
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(asks).toHaveLength(1)
    expect(onQuestionGone).not.toHaveBeenCalled()
    await shows('approved-110x32')
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(onQuestionGone).toHaveBeenCalledOnce()
    watcher.stopAll()
  })
})
