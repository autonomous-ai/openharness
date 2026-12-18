/**
 * `harness device notify`: an agent's question, its suggestion and its state composed into one line, tied to its caller
 * by the command's own environment, and the devices' answer printed (docs/plans/2026-11-22-needs-you-notify-design.md).
 * The devices are a spy: the listener's side is in services/devices.spec.ts.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { composeNotice, NOTICE_FULL, NOTICE_LIST_ANSWER_MAX } from '../lib/dialNotice.js'
import { formatAge, NOTICE_USAGE, noticeCaller, runNotice, type NoticeDeps } from './notice.js'

// Fake secrets are joined at run time, so no line of source holds a whole token for a secret scanner to flag.
const fake = (...parts: string[]) => parts.join('')

const CLAUDE = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'sess-1' }

/** [why]: the reason the devices' ask gives for its null. */
async function notify(words: string[], answer: Record<string, unknown> | number | null = { result: 'shown' }, deps: Partial<NoticeDeps> = {}, why?: string) {
  const out: string[] = []
  const err: string[] = []
  const ask = vi.fn(async (_message: unknown, options?: { why?: (reason: string) => void }) => {
    if (why) options?.why?.(why)
    return answer
  })
  const code = await runNotice(words, {
    dataDir: '/nowhere', env: {}, cwd: '/', ask,
    out: (line) => { out.push(line) }, err: (line) => { err.push(line) },
    ...deps,
  })
  return { code, out, err, sent: ask.mock.calls.map((call) => (call as unknown[])[0] as Record<string, unknown>) }
}

describe('harness device notify', () => {
  it('the answer is printed, and the exit is 0', async () => {
    for (const result of ['shown', 'limited', 'no dial']) {
      expect(await notify(['Connect the VPN'], { result })).toMatchObject({ code: 0, out: [result], err: [] })
    }
    for (const answer of [{}, { result: 'rm -rf' }]) {
      expect(await notify(['Connect the VPN'], answer), JSON.stringify(answer)).toMatchObject({ code: 0, out: ['no dial'], err: ['harness device notify: unknown result'] })
    }
    expect(await notify(['Connect the VPN', '--json'], { result: 'limited' })).toMatchObject({ code: 0, out: ['{"result":"limited"}'] })
  })

  it('not needed is printed as the others, with nothing on stderr and no id', async () => {
    for (const answer of [{ result: 'not needed' }, { result: 'not needed', id: '3f9a1c2e' }]) {
      expect(await notify(['Q', '--waiting'], answer, { env: CLAUDE })).toMatchObject({ code: 0, out: ['not needed'], err: [] })
      expect(await notify(['Q', '--waiting', '--json'], answer, { env: CLAUDE }))
        .toMatchObject({ code: 0, out: ['{"result":"not needed"}'], err: [] })
    }
  })

  it("the listener's own rate refusing the notice is limited, any other status no dial", async () => {
    expect(await notify(['Connect the VPN'], 429)).toMatchObject({ code: 0, out: ['limited'], err: [] })
    expect(await notify(['Connect the VPN', '--json'], 429)).toMatchObject({ code: 0, out: ['{"result":"limited"}'] })
    for (const status of [204, 400, 404, 413, 500]) {
      expect(await notify(['Connect the VPN'], status), String(status)).toMatchObject({ code: 0, out: ['no dial'], err: [`harness device notify: status ${status}`] })
    }
  })

  it('a no dial says why on stderr, but for no listener', async () => {
    const held = 'timeout before headers (2004 ms)'
    expect(await notify(['Connect the VPN'], null, {}, held)).toMatchObject({ code: 0, out: ['no dial'], err: [`harness device notify: ${held}`] })
    expect(await notify(['Connect the VPN', '--json'], null, {}, held)).toMatchObject({ code: 0, out: ['{"result":"no dial"}'], err: [`harness device notify: ${held}`] })
    expect(await notify(['Connect the VPN'], null, {}, 'no listener')).toMatchObject({ code: 0, out: ['no dial'], err: [] })
    expect(await notify(['Connect the VPN'], { result: 'later' })).toMatchObject({ code: 0, out: ['no dial'], err: ['harness device notify: unknown result'] })
    for (const result of ['no dial', 'shown']) {
      expect(await notify(['Connect the VPN'], { result })).toMatchObject({ code: 0, out: [result], err: [] })
    }
  })

  it('a long, many-line or unquoted text is one line', async () => {
    expect((await notify(['Connect', 'the', 'VPN'])).sent[0].text).toBe('Connect the VPN')
    const pasted = await notify(['line of output\n'.repeat(7_000).slice(0, 100_000)])
    expect(pasted.code).toBe(0)
    const text = pasted.sent[0].text as string
    expect([...text]).toHaveLength(120)
    expect(text.endsWith('…')).toBe(true)
    expect(text).not.toMatch(/\n/)
    expect((await notify(['--force', 'push', 'needs', 'you'])).sent[0].text).toBe('--force push needs you')
    expect((await notify(['--json', 'push', '--json', 'needs', 'you', '--json'])).sent[0].text).toBe('push needs you')
  })

  it('a notice the line cut by letters sends its whole text as full', async () => {
    const q = 'Which database should the new service use? '.repeat(7).slice(0, 300)
    const { sent } = await notify([q, '--suggest', 'Postgres', '--waiting'])
    expect(sent[0].text).toBe(composeNotice(q, 'Postgres', 'waiting'))
    expect(sent[0].full).toBe(composeNotice(q, 'Postgres', 'waiting', NOTICE_FULL))
    expect(sent[0].full).not.toBe(sent[0].text)
  })

  it('one cut by bytes alone sends full', async () => {
    const q = '€'.repeat(100)
    const { sent } = await notify([q])
    expect(sent[0].text).toBe(composeNotice(q))
    expect(sent[0].full).toBe(q)
  })

  it('one the line holds sends no full', async () => {
    expect((await notify(['Which DB?', '--suggest', 'Postgres', '--waiting'])).sent[0])
      .toStrictEqual({ type: 'notice', text: 'Waiting · Which DB? · Suggest: Postgres' })
  })

  it('--suggest and --waiting|--proceeding make one composed line, wherever they stand', async () => {
    const sends = async (words: string[]) => (await notify(words)).sent[0].text
    expect(await sends(['Which DB?', '--suggest', 'Postgres', '--proceeding'])).toBe('Proceeding · Which DB? · Doing: Postgres')
    expect(await sends(['--waiting', 'Which', '--suggest', 'Postgres', 'DB?'])).toBe('Waiting · Which DB? · Suggest: Postgres')
    // The last --suggest decides, and one with no word after it is no suggestion.
    expect(await sends(['Q', '--suggest', 'a', '--suggest', 'b'])).toBe('Q · Suggest: b')
    expect(await sends(['Q', '--suggest', 'a', '--suggest'])).toBe('Q')
    // Both states: the safer word.
    expect(await sends(['Q', '--proceeding', '--waiting'])).toBe('Waiting · Q')
    // Only the flags as words of their own: anything else is question text, and still rings.
    expect(await sends(['Q', '--suggest=x'])).toBe('Q --suggest=x')
    const one = await notify(['Which DB? --suggest Postgres --proceeding'])
    expect(one).toMatchObject({ code: 0, out: ['shown'] })
    expect(one.sent[0].text).toBe('Which DB? --suggest Postgres --proceeding')
  })

  it('a flag word right after --suggest is the suggestion, and the exit is 0', async () => {
    const slip = await notify(['Q', '--suggest', '--proceeding'])
    expect(slip).toMatchObject({ code: 0, out: ['shown'], err: [] })
    expect(slip.sent[0].text).toBe('Q · Suggest: --proceeding')
    const json = await notify(['Q', '--suggest', '--json'])
    expect(json).toMatchObject({ code: 0, out: ['shown'] })
    expect(json.sent[0].text).toBe('Q · Suggest: --json')
  })

  it('--json prints the answer as JSON with the new flags', async () => {
    const asked = await notify(['Q', '--waiting', '--json'])
    expect(asked).toMatchObject({ code: 0, out: ['{"result":"shown"}'] })
    expect(asked.sent[0].text).toBe('Waiting · Q')
  })

  it('no text is the usage, and nothing is sent', async () => {
    // A key in the suggestion alone says nothing of masking: nothing was sent.
    for (const words of [[], ['--json'], [' \n '], ['--suggest', 'x', '--waiting'], ['--suggest', fake('AKIA', 'IOSFODNN7EXAMPLE')], ['--proceeding'], ['--help'], ['-h']]) {
      expect(await notify(words), JSON.stringify(words)).toEqual({ code: 1, out: [], err: [NOTICE_USAGE], sent: [] })
    }
  })

  it('--help elsewhere in the question is text, and it rings', async () => {
    expect(await notify(['Does', '--help', 'work?'])).toMatchObject({ code: 0, out: ['shown'], sent: [{ text: 'Does --help work?' }] })
  })

  it('the usage names the flags', () => {
    expect(NOTICE_USAGE).toBe('harness device notify "<question>" [--suggest "<recommendation>"] [--waiting|--proceeding] [--json]  for an agent: ring the dial when it needs the person to decide or act; --list [--json] shows your open cards, --done <id>|all closes them')
  })

  it("notify prints shown and the card's id", async () => {
    expect(await notify(['Q'], { result: 'shown', id: '3f9a1c2e' }, { env: CLAUDE }))
      .toMatchObject({ code: 0, out: ['shown 3f9a1c2e'], err: [] })
    expect(await notify(['Q', '--json'], { result: 'shown', id: '3f9a1c2e' }, { env: CLAUDE }))
      .toMatchObject({ code: 0, out: ['{"result":"shown","id":"3f9a1c2e"}'] })
  })

  it('a caller with no session gets no id, as --done could not close the card with it', async () => {
    expect(await notify(['Q'], { result: 'shown', id: '3f9a1c2e' })).toMatchObject({ code: 0, out: ['shown'], err: [] })
    expect(await notify(['Q', '--json'], { result: 'shown', id: '3f9a1c2e' })).toMatchObject({ code: 0, out: ['{"result":"shown"}'] })
  })

  it('an answer without an id prints shown', async () => {
    for (const id of [undefined, '', '3F9A1C2E', '3f9a1c2', '3f9a1c2e0', 7]) {
      expect(await notify(['Q'], { result: 'shown', id }, { env: CLAUDE }), String(id)).toMatchObject({ code: 0, out: ['shown'] })
      expect(await notify(['Q', '--json'], { result: 'shown', id }, { env: CLAUDE }), String(id))
        .toMatchObject({ code: 0, out: ['{"result":"shown"}'] })
    }
    // Only a card shown has an id to print.
    expect(await notify(['Q'], { result: 'limited', id: '3f9a1c2e' }, { env: CLAUDE })).toMatchObject({ code: 0, out: ['limited'] })
  })

  it('the caller is read from the command\'s own environment', () => {
    expect(noticeCaller(CLAUDE, '/')).toEqual({ engine: 'claude', sessionId: 'sess-1' })
    expect(noticeCaller({ CLAUDE_CODE_SESSION_ID: 'sess-1' }, '/')).toEqual({})
    expect(noticeCaller({ CODEX_THREAD_ID: 't-1' }, '/')).toEqual({ engine: 'codex', sessionId: 't-1' })
    expect(noticeCaller({ ...CLAUDE, CODEX_THREAD_ID: 't-1' }, '/')).toEqual({ engine: 'claude', sessionId: 'sess-1' })
    expect(noticeCaller({ CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'sess 1' }, '/')).toEqual({})
    expect(noticeCaller({ CODEX_THREAD_ID: 'x'.repeat(200) }, '/')).toEqual({})
    expect(noticeCaller({}, '/Users/p/code/api')).toEqual({ folder: 'api' })
    expect(noticeCaller({}, '/')).toEqual({})
  })

  it('nothing else of the environment leaves', async () => {
    const { sent } = await notify(['Connect the VPN'], { result: 'shown' },
      { env: { ...CLAUDE, ORCA_PAIRING_CODE: 'secret-1' }, cwd: '/Users/p/code/api' })
    expect(Object.keys(sent[0]).sort()).toEqual(['engine', 'folder', 'sessionId', 'text', 'type'])
    expect(JSON.stringify(sent[0])).not.toContain('secret-1')
  })

  // Fake keys, shaped only to match.
  const KEY = fake('AKIA', 'IOSFODNN7EXAMPLE')
  const TOKEN = 'Zq8vR2xK9mP4tL7wB3nY6cF1hJ5gD0sA'

  it('a secret in the question or the suggestion is masked in all that is sent, and stderr counts it', async () => {
    // Long enough that the line is cut and full is sent too.
    const q = `Deploy failed with ${KEY}. ${'Which region should the retry use? '.repeat(5)}`
    const asked = await notify([q, '--suggest', `rotate ${TOKEN}`, '--waiting'])
    expect(asked).toMatchObject({ code: 0, out: ['shown'], err: ['harness device notify: 2 secrets masked as [secret]'] })
    const sent = JSON.stringify(asked.sent[0])
    expect(asked.sent[0].full).toBeDefined()
    expect(sent).not.toContain(KEY)
    expect(sent).not.toContain(TOKEN)
    expect(asked.sent[0].text).toContain('Deploy failed with [secret].')
    expect(asked.sent[0].full).toContain('Suggest: rotate [secret]')
    expect((await notify([`key ${KEY}`])).err).toEqual(['harness device notify: 1 secret masked as [secret]'])
  })

  it('nothing is said on stderr when nothing was masked', async () => {
    expect(await notify(['Which DB?', '--suggest', 'Postgres'])).toMatchObject({ code: 0, out: ['shown'], err: [] })
  })
})

describe('--list and --done', () => {
  const at = { env: CLAUDE, cwd: '/Users/p/code/api' }
  const caller = { engine: 'claude', sessionId: 'sess-1', folder: 'api' }
  const W = { id: '3f9a1c2e', ageS: 720, kind: 'waiting', line: 'Waiting · Which DB? · Suggest: Postgres' }
  const P = { id: '0b7d4e11', ageS: 5, kind: 'proceeding', line: 'Proceeding · Migrate · Doing: Postgres' }

  it("--list prints the caller's cards, one a line, oldest first", async () => {
    const ask = vi.fn(async () => ({ cards: [W, P] }))
    expect(await notify(['--list'], null, { ...at, ask })).toMatchObject({ code: 0, err: [], out: [
      '3f9a1c2e 12m waiting Waiting · Which DB? · Suggest: Postgres',
      '0b7d4e11 5s proceeding Proceeding · Migrate · Doing: Postgres',
    ] })
    expect(ask.mock.calls).toEqual([[{ type: 'noticeList', ...caller }, { maxBytes: NOTICE_LIST_ANSWER_MAX }]])
    // The answer is another process's data: what is not a card is left out.
    const odd = await notify(['--list'], { cards: [{ ...W, id: 'x' }, P, 'z'] }, at)
    expect(odd.out).toEqual(['0b7d4e11 5s proceeding Proceeding · Migrate · Doing: Postgres'])
  })

  it('--list --json prints them as an array', async () => {
    const listed = await notify(['--list', '--json'], { cards: [W, { ...P, extra: 'y' }] }, at)
    expect(listed).toMatchObject({ code: 0, err: [] })
    expect(listed.out).toHaveLength(1)
    // Only a card's own fields.
    expect(JSON.parse(listed.out[0])).toStrictEqual([W, P])
  })

  it('--list with none prints nothing, exit 0', async () => {
    for (const answer of [{ cards: [] }, { cards: [{ ...W, ageS: -1 }] }, { cards: 'x' }, {}, null, 404, 429]) {
      for (const words of [['--list'], ['--list', '--json']]) {
        expect(await notify(words, answer, at), JSON.stringify([words, answer])).toMatchObject({ code: 0, out: [], err: [] })
      }
    }
  })

  it("--done <id> and --done all send the caller's ask and print nothing", async () => {
    for (const id of ['3f9a1c2e', 'all']) {
      for (const answer of [{ closed: 1 }, { closed: 0 }, null, 400]) {
        expect(await notify(['--done', id], answer, at), JSON.stringify([id, answer]))
          .toEqual({ code: 0, out: [], err: [], sent: [{ type: 'noticeDone', ...caller, id }] })
      }
    }
    expect(await notify(['--done', 'all', '--json'], { closed: 2 }, at)).toMatchObject({ code: 0, out: [], err: [] })
  })

  it('--done with a malformed id sends nothing', async () => {
    for (const words of [['--done'], ['--done', ''], ['--done', '3F9A1C2E'], ['--done', '3f9a1c2'], ['--done', 'ALL'], ['--done', '--list']]) {
      expect(await notify(words, { closed: 1 }, at), JSON.stringify(words)).toEqual({ code: 0, out: [], err: [], sent: [] })
    }
  })

  it("typed outside an agent's session, --list and --done send nothing", async () => {
    for (const env of [{}, { CLAUDE_CODE_SESSION_ID: 'sess-1' }]) {
      for (const words of [['--list'], ['--list', '--json'], ['--done', '3f9a1c2e'], ['--done', 'all']]) {
        expect(await notify(words, { cards: [W] }, { env, cwd: '/Users/p/code/api' }), JSON.stringify([env, words]))
          .toEqual({ code: 0, out: [], err: [], sent: [] })
      }
    }
  })

  it('--done wins over --list and over a question', async () => {
    for (const words of [['--list', '--done', '3f9a1c2e'], ['Which', 'DB?', '--waiting', '--done', '3f9a1c2e', '--list']]) {
      expect(await notify(words, { closed: 1 }, at), JSON.stringify(words))
        .toEqual({ code: 0, out: [], err: [], sent: [{ type: 'noticeDone', ...caller, id: '3f9a1c2e' }] })
    }
    // --list over a question: nothing rings.
    expect((await notify(['Which', 'DB?', '--list'], { cards: [] }, at)).sent).toEqual([{ type: 'noticeList', ...caller }])
  })

  it('formatAge: seconds under a minute, minutes under an hour, else hours', () => {
    expect([0, 59, 60, 3599, 3600, 86_399].map(formatAge)).toEqual(['0s', '59s', '1m', '59m', '1h', '23h'])
  })
})

describe('a dial elsewhere (#5597)', () => {
  const HOST = { machineId: 'm-studio', name: 'Mac Studio' }
  /** What machines.json says of the account's dials: [hosts] linked here, [unlinked] not. */
  const dials = (hosts: typeof HOST[], unlinked: typeof HOST[] = []) =>
    ({ hosts, unlinked: unlinked.map((m) => ({ ...m, reason: 'not_yet' as const })), here: false })
  type Answer = Record<string, unknown> | number | null
  /** The devices' listener answers [answers] in turn, each a null with `no listener` until one is not. */
  function listener(...answers: Answer[]) {
    return vi.fn(async (_message: unknown, options?: { why?: (reason: string) => void }) => {
      const answer = answers.length > 1 ? answers.shift() as Answer : answers[0]
      if (answer === null) options?.why?.('no listener')
      return answer
    })
  }

  it('wakes the devices for a dial elsewhere, then shows the card', async () => {
    const ask = listener(null, { result: 'shown', id: '3f9a1c2e' })
    const wake = vi.fn(async () => true)
    const hosts = vi.fn(() => dials([HOST]))
    expect(await notify(['Q'], null, { env: CLAUDE, ask, wake, dials: hosts })).toMatchObject({ code: 0, out: ['shown 3f9a1c2e'], err: [] })
    expect(wake.mock.calls).toEqual([[5_000]])
    expect(ask.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      { type: 'notice', text: 'Q', engine: 'claude', sessionId: 'sess-1' },
      { type: 'notice', text: 'Q', engine: 'claude', sessionId: 'sess-1' },
    ])
    // --list and --done never wake the devices.
    for (const words of [['--list'], ['--done', 'all']]) {
      const quiet = vi.fn(async () => true)
      expect(await notify(words, null, { env: CLAUDE, ask: listener(null), wake: quiet, dials: hosts }), JSON.stringify(words))
        .toMatchObject({ code: 0, out: [], err: [] })
      expect(quiet).not.toHaveBeenCalled()
    }
  })

  it('says the devices did not start in 5 s', async () => {
    const said = 'harness device notify: devices did not start in 5 s'
    // No wake within 5 s: the notice is not asked again.
    const once = listener(null, { result: 'shown' })
    expect(await notify(['Q'], null, { ask: once, wake: async () => false, dials: () => dials([HOST]) }))
      .toMatchObject({ code: 0, out: ['no dial'], err: [said] })
    expect(once).toHaveBeenCalledTimes(1)
    // Woken, and still no listener.
    const twice = listener(null)
    expect(await notify(['Q', '--json'], null, { ask: twice, wake: async () => true, dials: () => dials([HOST]) }))
      .toMatchObject({ code: 0, out: ['{"result":"no dial"}'], err: [said] })
    expect(twice).toHaveBeenCalledTimes(2)
  })

  it('answers no dial at once with no dial elsewhere, or a list with no dial flag', async () => {
    const wake = vi.fn(async () => true)
    expect(await notify(['Q'], null, { ask: listener(null), wake, dials: () => dials([]) })).toMatchObject({ code: 0, out: ['no dial'], err: [] })
    // An old backend's rows carry no dial: machines.json read as it is, with no host in it.
    const dataDir = mkdtempSync(join(tmpdir(), 'notice-'))
    writeFileSync(join(dataDir, 'machines.json'), JSON.stringify({ machines: [
      { machineId: 'm-studio', name: 'Mac Studio', state: 'ready', authMode: 'remote', local: false },
    ] }))
    const ask = listener(null)
    expect(await notify(['Q'], null, { dataDir, ask, wake })).toMatchObject({ code: 0, out: ['no dial'], err: [] })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(wake).not.toHaveBeenCalled()
    // Another null than no listener is no reason to wake: the devices run.
    const hosts = vi.fn(() => dials([HOST]))
    expect(await notify(['Q'], null, { wake, dials: hosts }, 'timeout before headers (5004 ms)')).toMatchObject({ out: ['no dial'] })
    // Read once, for the answer's words alone.
    expect(hosts).toHaveBeenCalledTimes(1)
    expect(wake).not.toHaveBeenCalled()
  })

  it('names a dial host this computer holds no pin for, why, and what helps (#5597, the PO)', async () => {
    const LINE = 'no dial: Mac Studio is not trusted here yet; it will be once both are signed in and online'
    const WHY = 'harness device notify: not linked · not_yet'
    // No devices here: nothing to wake for, so the answer is at once.
    const wake = vi.fn(async () => true)
    expect(await notify(['Q'], null, { ask: listener(null), wake, dials: () => dials([], [HOST]) })).toMatchObject({ code: 0, out: [LINE], err: [WHY] })
    expect(wake).not.toHaveBeenCalled()
    expect(await notify(['Q', '--json'], null, { ask: listener(null), wake, dials: () => dials([], [HOST]) }))
      .toMatchObject({ code: 0, out: ['{"result":"no dial","unlinked":[{"name":"Mac Studio","reason":"not_yet"}]}'], err: [WHY] })
    // The devices run and answer no dial: the same line.
    expect(await notify(['Q'], { result: 'no dial' }, { dials: () => dials([], [HOST]) })).toMatchObject({ out: [LINE] })
    // A dial it can reach that took nothing: no line of the unlinked one, and nothing read for a card shown.
    expect(await notify(['Q'], { result: 'no dial' }, { dials: () => dials([HOST], [{ machineId: 'm-air', name: 'MacBook Air' }]) })).toMatchObject({ out: ['no dial'] })
    const read = vi.fn(() => dials([], [HOST]))
    expect(await notify(['Q'], { result: 'shown' }, { dials: read })).toMatchObject({ out: ['shown'] })
    expect(read).not.toHaveBeenCalled()
  })

  it('names each host that did not answer', async () => {
    const missed = ['Mac Studio', 'MacBook Pro']
    expect(await notify(['Q'], { result: 'no dial', missed })).toMatchObject({ code: 0, out: ['no dial'], err: [
      'harness device notify: Mac Studio did not answer',
      'harness device notify: MacBook Pro did not answer',
    ] })
    // Only with no dial.
    for (const result of ['shown', 'limited', 'not needed']) {
      expect(await notify(['Q'], { result, missed }), result).toMatchObject({ code: 0, out: [result], err: [] })
    }
  })

  it("waits 5 s for a notice's answer", async () => {
    const ask = vi.fn(async () => ({ result: 'shown' }))
    await notify(['Q'], null, { ask })
    expect((ask.mock.calls[0] as unknown[])[1]).toMatchObject({ timeoutMs: 5_000 })
    // The other asks stay as they are.
    const at = { env: CLAUDE, ask: vi.fn(async () => ({ cards: [] })) }
    await notify(['--list'], null, at)
    await notify(['--done', 'all'], null, at)
    expect(at.ask.mock.calls).toEqual([
      [{ type: 'noticeList', engine: 'claude', sessionId: 'sess-1' }, { maxBytes: NOTICE_LIST_ANSWER_MAX }],
      [{ type: 'noticeDone', engine: 'claude', sessionId: 'sess-1', id: 'all' }],
    ])
  })

  it('ignores a missed list past its bounds', async () => {
    const name = (i: number) => `machine ${i}`
    // Seventeen names: the list is ignored.
    expect(await notify(['Q'], { result: 'no dial', missed: Array.from({ length: 17 }, (_, i) => name(i)) }))
      .toMatchObject({ code: 0, out: ['no dial'], err: [] })
    for (const missed of ['Mac Studio', { 0: 'Mac Studio' }, 7, null]) {
      expect(await notify(['Q'], { result: 'no dial', missed }), JSON.stringify(missed)).toMatchObject({ code: 0, out: ['no dial'], err: [] })
    }
    // A name that is not a string of 1 to 64 letters on one line is left out; sixteen are all named.
    const sixteen = Array.from({ length: 16 }, (_, i) => name(i))
    expect((await notify(['Q'], { result: 'no dial', missed: sixteen })).err).toHaveLength(16)
    expect(await notify(['Q'], { result: 'no dial', missed: ['x'.repeat(65), '', 7, 'a\nb', 'x'.repeat(64)] }))
      .toMatchObject({ code: 0, out: ['no dial'], err: [`harness device notify: ${'x'.repeat(64)} did not answer`] })
  })
})
