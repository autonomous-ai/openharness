import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { NEW_USAGE, parseNewArgs } from '../lib/newCommand.js'
import { signedInForTest, signedOutForTest } from '../testing/agentSettings.js'
import { ACCOUNTS_USAGE, accountsCommand } from './accounts.js'
import { EXIT, TELL_USAGE, VIA_MCP_ENV, WATCH_USAGE, type ClientDeps } from './commands.js'
import { AgentClientError, type Daemon, type Where } from './daemon.js'
import { Ledger, ledgerPath } from './ledger.js'
import type { Frame } from './model.js'
import { WAIT_USAGE } from './readUsage.js'
import { SWITCH_USAGE } from './switch.js'

/** The computer's clock: UTC, and 12-hour unless a case says so. */
const clock = vi.hoisted(() => ({ h24: false }))
vi.mock('../cable/dialClock.js', async (original) => ({
  ...await original<typeof import('../cable/dialClock.js')>(), hour24: () => clock.h24, localOffsetMin: () => 0,
}))

type Json = Record<string, any>
const at = (time: string): number => Date.parse(`2026-12-${time}:00Z`)
const NOW = at('19T13:40'), MIN = 60_000, HOUR = 60 * MIN

const frame = (id: string, over: Partial<Frame> = {}): Frame => ({
  id, sessionId: `s-${id}`, name: id, engine: 'claude', status: 'active', activity: { state: 'idle' }, tmuxPane: `%${id}`,
  createdAt: '2026-12-19T10:00:00Z', updatedAt: '2026-12-19T11:59:00Z', ...over,
})
const used = (usedPercent: number, resetsAt: number | null) => ({ usedPercent, resetsAt })
/** A service's line for a Codex sign-in that did not answer on a Mac (accounts/identity.ts). */
const KEYCHAIN = "Codex may be waiting for keychain access. Allow it, then refresh."
/** An account with room, read a minute ago. */
const account = (label: string, over: Json = {}): Json => ({
  label, state: 'ready', fiveHour: used(7, at('19T17:10')), week: used(12, at('24T08:00')), readAt: NOW - MIN,
  limited: null, limitedModels: [], agents: [], moreAgents: 0, newAgents: false, yours: false, ...over,
})
const bare = (label: string, state: string, over: Json = {}): Json => account(label, { state, fiveHour: null, week: null, readAt: null, ...over })
/** One at its 5-hour limit. */
const spent = (label: string, until = at('19T15:45'), over: Json = {}): Json =>
  account(label, { state: 'limited', fiveHour: used(100, until), week: used(61, at('21T09:00')), limited: { by: '5h', until }, ...over })
const listed = (claude: Json[], codex: Json[] = []): Json => ({ labels: true, engines: [{ engine: 'claude', accounts: claude }, { engine: 'codex', accounts: codex }] })
const standing = (id: string, over: Json = {}, more: Json = {}): Json =>
  ({ id, account: 'System default', limit: { window: '5h', resetsAt: at('19T15:45'), next: 'Work', ...over }, ...more })

type Answer = Json | ((payload: Json) => Json | Promise<Json>)
/** A machine whose daemon lists [frames], and whose service answers the three shapes of `accounts_list`. */
class Machine implements Daemon {
  sent: Json[] = []
  closed = false
  constructor(readonly machineId: string, readonly frames: Frame[], readonly its: { list?: Answer; agents?: Json[] | Answer; next?: Answer } = {}) {}
  async request(type: string, payload: Json = {}): Promise<Json> {
    this.sent.push({ type, ...payload })
    if (type === 'agents_list') return { agents: this.frames.filter((f) => payload.includeStopped || f.status !== 'stopped') }
    if (type !== 'accounts_list') return { error: 'UNSUPPORTED' }
    const { list = listed([account('System default')]), agents = [], next } = this.its
    const answer = payload.next !== undefined ? next ?? {} : payload.agents === undefined ? list : Array.isArray(agents) ? { labels: true, cursor: 0, agents, events: [] } : agents
    return typeof answer === 'function' ? answer(payload) : answer
  }
  /** What the service was asked. */
  get asked(): Json[] { return this.sent.filter(({ type }) => type === 'accounts_list').map(({ type: _, ...payload }) => payload) }
  close(): void { this.closed = true }
}

let dir: string, where: Where
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-accounts-'))
  writeFileSync(join(dir, 'machine-name'), 'Mac Studio\n')
  where = { port: 1, dataDir: dir, machineId: 'm', harnessPane: true }
  clock.h24 = false
})
afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); signedOutForTest() })

const TEAM = () => [frame('lead'), frame('reviewer'), frame('api-tests')]
const HERE = { machineId: 'm', label: 'Mac Studio', status: 'running', current: true }
const there = (machineId: string, label: string) => ({ machineId, label, status: 'running', current: false })

/** `harness accounts` run in the pane of `lead`, unless [over] says otherwise, with [others] beside this machine. */
async function run(argv: string[], here = new Machine('m', TEAM()), over: Partial<ClientDeps> & { others?: Record<string, Machine> } = {}) {
  const { others = {}, ...deps } = over, out: string[] = [], err: string[] = [], opened: string[] = []
  const code = await accountsCommand(argv, {
    pane: '%lead', env: {}, where: () => where, now: () => NOW, out: (l) => out.push(l), err: (l) => err.push(l),
    open: async (_where, machineId = 'm') => {
      opened.push(machineId)
      if (machineId === 'm') return here
      if (!others[machineId]) throw new AgentClientError('NO_PEER_LINK', 'That machine is not linked to this one.')
      return others[machineId]
    },
    ledger: (d) => new Ledger(ledgerPath(d)),
    machines: async () => [HERE, ...Object.keys(others).map((id) => there(id, id === 'mini' ? 'Mac mini' : id))],
    ...deps,
  })
  return { code, out: out.join('\n'), err: err.join('\n'), json: () => JSON.parse(out.join('\n')) as Json, opened }
}
const PERSON: Partial<ClientDeps> = { pane: undefined }
/** What the usage ends with. */
const ACCOUNTS_GUIDE = ACCOUNTS_USAGE.split('\n\n').slice(2).join('\n\n')
const OUTSIDE: Partial<ClientDeps> = { pane: undefined, env: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x' } }
const started = (agentId: string, machineId = 'm') => new Ledger(ledgerPath(dir)).append({
  at: NOW, depth: 1, by: { machineId: 'm', agentId: 'lead', name: 'lead', engine: 'claude' }, child: { machineId, agentId, name: agentId },
})

/** The plan's own example. */
const STUDIO = () => new Machine('m', TEAM(), {
  list: listed([
    spent('System default', undefined, { agents: ['reviewer', 'lead'], yours: true }),
    account('Work', { agents: ['api-tests'], newAgents: true }),
    bare('Account 3', 'signed_out'),
  ], [account('System default', { fiveHour: used(41, at('19T18:10')), week: used(30, at('25T13:00')), newAgents: true })]),
  agents: [{ id: 'lead', account: 'System default' }, standing('reviewer'), { id: 'api-tests', account: 'Work' }],
})

describe('the list', () => {
  it('every machine, its accounts by their labels, what is left of each, and who runs on it', async () => {
    const studio = STUDIO(), { code, out, err } = await run([], studio, { machines: async () => [HERE, there('book', 'MacBook Pro')] })
    expect([code, err]).toEqual([EXIT.ok, ''])
    expect(out).toBe(`Mac Studio (this machine)
  Claude Code
    System default   5h 100% used, resets 3:45 pm · week 61% used, resets Mon 9:00 am · Limited until 3:45 pm
      you, reviewer
    Work             5h 7% used, resets 5:10 pm · week 12% used, resets Thu 8:00 am · new agents
      api-tests
    Account 3        signed out
  Codex
    System default   5h 41% used, resets 6:10 pm · week 30% used, resets Fri 1:00 pm · new agents
MacBook Pro: unreachable. That machine is not linked to this one.
Next: harness switch reviewer --account Work  (it stands at its 5-hour limit)`)
    expect(studio.asked).toEqual([{ labels: true, agentId: 'lead' }, { labels: true, agents: 'all' }])
    expect(studio.closed).toBe(true)
  })

  it('the same as JSON, with each time as ISO', async () => {
    const { code, json } = await run(['--json'], STUDIO(), { machines: async () => [HERE, there('book', 'MacBook Pro')] })
    const rest = { limited: null, limitedModels: [], agents: [], moreAgents: 0, newAgents: false, yours: false }
    const week = { usedPercent: 12, resetsAt: '2026-12-24T08:00:00.000Z' }, readAt = '2026-12-19T13:39:00.000Z'
    expect([code, json()]).toEqual([EXIT.ok, {
      you: 'lead',
      machines: [{
        machine: 'Mac Studio', current: true, state: 'ok',
        engines: [{ engine: 'claude', accounts: [
          { ...rest, label: 'System default', state: 'limited', fiveHour: { usedPercent: 100, resetsAt: '2026-12-19T15:45:00.000Z' }, week: { usedPercent: 61, resetsAt: '2026-12-21T09:00:00.000Z' }, readAt,
            limited: { by: '5h', until: '2026-12-19T15:45:00.000Z' }, agents: ['reviewer', 'lead'], yours: true },
          { ...rest, label: 'Work', state: 'ready', fiveHour: { usedPercent: 7, resetsAt: '2026-12-19T17:10:00.000Z' }, week, readAt, agents: ['api-tests'], newAgents: true },
          { ...rest, label: 'Account 3', state: 'signed_out', fiveHour: null, week: null, readAt: null },
        ] }, { engine: 'codex', accounts: [
          { ...rest, label: 'System default', state: 'ready', fiveHour: { usedPercent: 41, resetsAt: '2026-12-19T18:10:00.000Z' }, week: { usedPercent: 30, resetsAt: '2026-12-25T13:00:00.000Z' }, readAt, newAgents: true },
        ] }],
      }, { machine: 'MacBook Pro', current: false, state: 'unreachable', detail: 'That machine is not linked to this one.' }],
      next: [{ run: 'harness switch reviewer --account Work', when: 'it stands at its 5-hour limit' }],
    }])
  })

  /** The line of one account, without its label. */
  const lineOf = async (its: Json): Promise<string> =>
    (await run([], new Machine('m', TEAM(), { list: listed([its]) }), PERSON)).out.split('\n')[2].trim().slice(its.label.length).trim()
  it.each<[string, Json, string]>([
    ['read long ago: how long', account('Work', { readAt: NOW - 40 * MIN }), '5h 7% used, resets 5:10 pm · week 12% used, resets Thu 8:00 am (40 min ago)'],
    ['read hours ago', account('Work', { readAt: NOW - 3 * HOUR }), '5h 7% used, resets 5:10 pm · week 12% used, resets Thu 8:00 am (3 h ago)'],
    ['read ten minutes ago: as if now', account('Work', { readAt: NOW - 10 * MIN }), '5h 7% used, resets 5:10 pm · week 12% used, resets Thu 8:00 am'],
    ['never read', bare('Work', 'ready'), 'usage unknown'],
    ['with a week alone', account('Work', { fiveHour: null }), 'week 12% used, resets Thu 8:00 am'],
    ['with a 5-hour window alone, read long ago', account('Work', { week: null, readAt: NOW - 20 * MIN }), '5h 7% used, resets 5:10 pm (20 min ago)'],
    ['a window whose reset nobody said', account('Work', { week: null, fiveHour: used(6.6, null) }), '5h 7% used'],
    ["its engine didn't say who is signed in", bare('Work', 'unknown'), 'sign-in unknown · usage unknown'],
    ['the same, read earlier', account('Work', { state: 'unknown', week: null }), 'sign-in unknown · 5h 7% used, resets 5:10 pm'],
    ["the same, with its service's line for it (#6006)", bare('Work', 'unknown', { unknownLine: KEYCHAIN }), `${KEYCHAIN} · usage unknown`],
    ['a line that is no text: the plain words', bare('Work', 'unknown', { unknownLine: 7 }), 'sign-in unknown · usage unknown'],
    ['an empty line: the plain words', bare('Work', 'unknown', { unknownLine: '' }), 'sign-in unknown · usage unknown'],
    ['a line beside a state that is known: not said', account('Work', { unknownLine: KEYCHAIN }), '5h 7% used, resets 5:10 pm · week 12% used, resets Thu 8:00 am'],
    ['a line with control characters, on one line', bare('Work', 'unknown', { unknownLine: 'Codex\n\u0007waits\u0000' }), 'Codex waits · usage unknown'],
    ['a line of control characters alone: the plain words', bare('Work', 'unknown', { unknownLine: '\u0007 \u001b' }), 'sign-in unknown · usage unknown'],
    ['a line with separators and format characters: no bidi turn or zero-width space, on one line', bare('Work', 'unknown', { unknownLine: 'Codex\u2028may\u202e wait\u200b' }), 'Codex may wait · usage unknown'],
    ['a line of format characters alone: the plain words', bare('Work', 'unknown', { unknownLine: '\u202e\u200b' }), 'sign-in unknown · usage unknown'],
    ['a line with an escape: what is left of it is inert text', bare('Work', 'unknown', { unknownLine: 'Codex \u001b[2Jwaits' }), 'Codex [2Jwaits · usage unknown'],
    ['signed out', bare('Work', 'signed_out'), 'signed out'],
    ['an API key', bare('Work', 'no_subscription'), 'no subscription'],
    ['its folder is gone, and new agents start there', bare('Work', 'missing', { newAgents: true }), 'folder not found · new agents'],
    ['at a limit another machine told of', bare('Work', 'limited', { limited: { by: 'week', until: at('21T09:00') } }), 'usage unknown · Limited until Mon 9:00 am'],
    ['at a limit nobody knows the end of', account('Work', { state: 'limited', week: null }), '5h 7% used, resets 5:10 pm · Limited'],
    ["a model's week", account('Work', { fiveHour: null, limitedModels: [{ model: 'Opus', until: at('24T08:00') }] }), 'week 12% used, resets Thu 8:00 am · Opus limited until Thu 8:00 am'],
    ['paused: that first', account('Work', { paused: true, fiveHour: used(35, at('19T15:45')) }), 'paused · 5h 35% used, resets 3:45 pm · week 12% used, resets Thu 8:00 am'],
    ['paused and signed out', bare('Work', 'signed_out', { paused: true }), 'paused · signed out'],
    ['paused by what is not true', account('Work', { paused: 'yes' }), '5h 7% used, resets 5:10 pm · week 12% used, resets Thu 8:00 am'],
  ])('an account %s', async (_, its, line) => { expect(await lineOf(its)).toBe(line) })

  it('an unknown one has its line in --json, and the field is left out otherwise (#6006)', async () => {
    const here = new Machine('m', TEAM(), { list: listed([
      bare('Work', 'unknown', { unknownLine: KEYCHAIN }), bare('Spare', 'unknown'), account('Home', { unknownLine: KEYCHAIN }),
      bare('Bell', 'unknown', { unknownLine: '\u0007' }), bare('Turn', 'unknown', { unknownLine: '\u202e\u200b' }),
      bare('Long', 'unknown', { unknownLine: `${'a'.repeat(158)}\u{1F600}${'b'.repeat(10)}` }),
    ]) })
    const [work, spare, home, bell, turn, long] = (await run(['--json'], here, PERSON)).json().machines[0].engines[0].accounts
    expect([work.unknownLine, 'unknownLine' in spare, 'unknownLine' in home, 'unknownLine' in bell, 'unknownLine' in turn, long.unknownLine])
      .toEqual([KEYCHAIN, false, false, false, false, `${'a'.repeat(158)}…`])
  })

  it('a paused account has paused: true in --json, and the field is left out otherwise (#5904)', async () => {
    const here = new Machine('m', TEAM(), { list: listed([account('Work', { paused: true }), account('Spare', { paused: 'yes' })]) })
    const [work, spare] = (await run(['--json'], here, PERSON)).json().machines[0].engines[0].accounts
    expect([work.paused, 'paused' in spare]).toEqual([true, false])
  })

  it('says a time by a 24-hour clock where the computer has one', async () => {
    clock.h24 = true
    expect(await lineOf(account('Work', { week: null }))).toBe('5h 7% used, resets 17:10')
  })

  it('who runs on an account: you first, also where the names end before yours, and how many more', async () => {
    const twenty = Array.from({ length: 20 }, (_, i) => `h${i}`)
    const on = async (its: Json, over: Partial<ClientDeps> = {}) => (await run([], new Machine('m', TEAM(), { list: listed([account('System default', its)]) }), over)).out.split('\n')[3].trim()
    expect(await on({ agents: ['reviewer', 'lead'], moreAgents: 2, yours: true })).toBe('you, reviewer and 2 more')
    expect(await on({ agents: twenty, moreAgents: 3, yours: true })).toBe(`you, ${twenty.join(', ')} and 2 more`)
    expect(await on({ agents: twenty, moreAgents: 1, yours: true })).toBe(`you, ${twenty.join(', ')}`)
    expect(await on({ agents: ['reviewer', 'lead'] }, PERSON)).toBe('reviewer, lead')
    // As `harness ps` has it: a title cut at 32, on one line.
    expect(await on({ agents: ['so we have built harness web, and then\n\u001b[2Jsome'] }, PERSON)).toBe('so we have built harness web, a…')
  })

  it('a name shows as it is: no bidi override, no zero-width mark, no half an emoji, and on one line (#6008)', async () => {
    const on = async (agents: string[]) => (await run([], new Machine('m', TEAM(), { list: listed([account('System default', { agents })]) }), PERSON)).out.split('\n')[3].trim()
    expect(await on(['spare\u202Eexe.doc', 'sp\u200Ba\u200Dr\u2060e\uFEFF'])).toBe('spareexe.doc, spare')
    expect(await on([`${'a'.repeat(30)}😀b`])).toBe(`${'a'.repeat(30)}…`)
    expect(await on(['one\ntwo'])).toBe('one two')
    // A name with nothing left to show is counted, not shown as an empty slot, here and in --json.
    expect(await on(['\u200B\u202E', 'lead'])).toBe('lead and 1 more')
    expect(await on([' \u200B ', 'lead'])).toBe('lead and 1 more')
    const json = await run(['--json'], new Machine('m', TEAM(), { list: listed([account('System default', { agents: [' \u200B ', 'le\u202Ead'], moreAgents: 2 })]) }), PERSON)
    expect(json.json().machines[0].engines[0].accounts[0]).toMatchObject({ agents: ['lead'], moreAgents: 3 })
  })

  it('a machine\'s name with a line break in it adds no line (#6008)', async () => {
    const { out } = await run([], STUDIO(), { machines: async () => [HERE, there('book', 'Mac\nBook: fake')] })
    expect(out.split('\n')).toContain('Mac Book: fake: unreachable. That machine is not linked to this one.')
  })

  it('in a plain terminal nothing is you and nothing is next; an agent outside Harness is no harness on an account', async () => {
    for (const [over, you, shapes] of [[PERSON, null, 1], [OUTSIDE, 'Claude Code', 2]] as const) {
      const studio = STUDIO(), { json } = await run(['--json'], studio, over)
      expect([json().you, studio.asked.length, studio.asked[0]]).toEqual([you, shapes, { labels: true }])
      expect(json().next).toEqual(you ? [{ run: 'harness switch reviewer --account Work', when: 'it stands at its 5-hour limit' }] : [])
    }
  })
})

describe('each machine', () => {
  const EMAIL = 'b@example.invalid', UPDATE = 'Mac mini: update Harness to see its accounts.'
  it.each<[string, Json]>([
    ['it knows no such request', { error: 'UNSUPPORTED' }],
    ['part 2, with emails', { engines: [{ engine: 'claude', accounts: [{ id: 'x1', name: 'Work', email: EMAIL, organization: 'Acme' }] }], newAgents: {} }],
    ['an email for a label', listed([account('System default'), account(EMAIL)])],
    ['what is no label', listed([account('Work\u001b[2J')])],
    ['a label too long', listed([account('x'.repeat(65))])],
    ['accounts that are none', { labels: true, engines: [{ engine: 'claude', accounts: 'x' }] }],
    ['no accounts', { labels: true }],
    ['an error with words', { error: `no ${EMAIL}`, detail: 'Acme' }],
    ['nothing', {}],
  ])('an older Harness there, %s: it is to be updated, and nothing of its answer is said', async (_, list) => {
    const mini = () => ({ mini: new Machine('mini', [], { list }) })
    const text = await run([], undefined, { others: mini() }), json = await run(['--json'], undefined, { others: mini() })
    expect([text.code, text.out.split('\n').at(-1)]).toEqual([EXIT.ok, UPDATE])
    expect(json.json().machines[1]).toEqual({ machine: 'Mac mini', current: false, state: 'unsupported', detail: 'update Harness to see its accounts.' })
    expect(text.out + text.err + json.out + json.err).not.toMatch(/example\.invalid|Acme|x1|\u001b/)
  })

  it('what it has beside the labels is never said, and what is not as it should be is left out', async () => {
    const its = account('Work', { email: EMAIL, id: 'acct-1', key: 'key-1', home: '/Users/x/.claude-work', plan: 'max',
      fiveHour: { usedPercent: 'lots', resetsAt: EMAIL }, week: { usedPercent: 12, resetsAt: 9e15, by: EMAIL }, readAt: EMAIL, limited: { by: EMAIL, until: 1 },
      limitedModels: [{ model: EMAIL, until: at('24T08:00') }, EMAIL, null], agents: [{ name: EMAIL }, 'scout'], moreAgents: -1, newAgents: EMAIL, yours: true, state: EMAIL })
    const mini = () => ({ mini: new Machine('mini', [], { list: { ...listed([its]), email: EMAIL, engines: [{ engine: 'claude', organization: 'Acme', accounts: [its] }, { engine: EMAIL, accounts: [its] }, null] } }) })
    const text = await run(['--machine', 'Mac mini'], undefined, { others: mini() }), json = await run(['--machine', 'Mac mini', '--json'], undefined, { others: mini() })
    expect(text.out).toBe('Mac mini\n  Claude Code\n    Work   sign-in unknown · week 12% used\n      scout')
    expect(json.json().machines).toEqual([{ machine: 'Mac mini', current: false, state: 'ok', engines: [{ engine: 'claude', accounts: [{
      label: 'Work', state: 'unknown', fiveHour: null, week: { usedPercent: 12, resetsAt: null }, readAt: null, limited: null, limitedModels: [], agents: ['scout'], moreAgents: 0, newAgents: false, yours: false,
    }] }] }])
    expect(text.out + json.out).not.toMatch(/example\.invalid|Acme|acct-1|key-1|claude-work|max/)
  })

  it('a reading counts from 0 to 100 alone, and no more names are kept than a service ever sends', async () => {
    const names = Array.from({ length: 500 }, (_, i) => `h${i}`)
    const its = account('Work', { fiveHour: used(1e9, null), week: used(-5, null), agents: names })
    const here = () => new Machine('m', TEAM(), { list: listed([its, account('Spare', { fiveHour: used(0, null), week: used(100, null) })]) })
    const [work, spare] = (await run(['--json'], here())).json().machines[0].engines[0].accounts
    expect([work.fiveHour, work.week, work.agents]).toEqual([{ usedPercent: 100, resetsAt: null }, null, names.slice(0, 20)])
    expect([spare.fiveHour.usedPercent, spare.week.usedPercent]).toEqual([0, 100])
    const { out } = await run([], here())
    expect(out).toContain('100% used')
    expect(out).toContain('h19')
    expect(out).not.toContain('h20')
  })

  it.each([
    ['SERVICE_UNAVAILABLE', 'failed', 'could not read its accounts. Try again.'],
    ['INTERNAL', 'failed', 'could not read its accounts. Try again.'],
    ['OWNER_REQUIRED', 'refused', 'its accounts are not yours to see.'],
    ['GUEST_NOT_ALLOWED', 'refused', 'its accounts are not yours to see.'],
  ])('%s: said, and no update is asked for', async (error, state, detail) => {
    const { code, out, json } = await run(['--json'], undefined, { others: { mini: new Machine('mini', [], { list: { error } }) } })
    expect([code, json().machines[1]]).toEqual([EXIT.ok, { machine: 'Mac mini', current: false, state, detail }])
    expect((await run([], undefined, { others: { mini: new Machine('mini', [], { list: { error } }) } })).out).toContain(`\nMac mini: ${detail}`)
    expect(out).not.toContain(error)
  })

  it('no machine that could be read is exit 1, with why', async () => {
    const { code, out } = await run([], new Machine('m', TEAM(), { list: { error: 'UNSUPPORTED' } }))
    expect([code, out]).toEqual([EXIT.failed, 'Mac Studio: update Harness to see its accounts.'])
    const off = await run(['--machine', 'off'], undefined, { machines: async () => [HERE, there('off', 'off')] })
    expect([off.code, off.out]).toEqual([EXIT.failed, 'off: unreachable. That machine is not linked to this one.'])
  })

  it('--machine asks that one alone, where nobody is you; this one by its name is this one', async () => {
    const studio = STUDIO(), mini = new Machine('mini', [frame('lead')], { list: listed([account('System default', { agents: ['lead'], yours: true })]) }), office = new Machine('office', [])
    const { out, opened } = await run(['--machine', 'mini'], studio, { others: { mini, office } })
    expect(out).toBe('Mac mini\n  Claude Code\n    System default   5h 7% used, resets 5:10 pm · week 12% used, resets Thu 8:00 am\n      lead')
    expect([opened, studio.asked, mini.asked[0], mini.closed]).toEqual([['m', 'mini'], [], { labels: true }, true])
    expect((await run(['--machine', 'Mac Studio'], STUDIO(), { others: { mini } })).opened).toEqual(['m'])
  })

  it('signed out of Harness, or with the account out of reach: this computer alone, exit 0, and why', async () => {
    const away = { machines: async () => { throw new Error(`no answer for ${EMAIL}`) } }
    const out = await run([], STUDIO(), away)
    expect([out.code, out.out.split('\n').slice(-2)]).toEqual([EXIT.ok, ['Other machines: sign in to Harness to see them.', 'Next: harness switch reviewer --account Work  (it stands at its 5-hour limit)']])
    expect((await run(['--json'], STUDIO(), away)).json()).toMatchObject({ machines: [{ state: 'ok' }], otherMachines: 'sign in to Harness to see them.' })
    signedInForTest()
    const unreached = await run([], STUDIO(), { ...away, ...PERSON })
    expect([unreached.code, unreached.out.split('\n').at(-1)]).toEqual([EXIT.ok, 'Other machines: Harness could not list them. Try again.'])
    expect(out.out + out.err + unreached.out + unreached.err).not.toContain(EMAIL)
  })

  it('this computer is asked while the list of the others is on its way', async () => {
    const studio = STUDIO(), { code, opened } = await run([], studio, { others: { mini: new Machine('mini', []) }, machines: async () => {
      await vi.waitFor(() => expect(studio.asked.length).toBeGreaterThan(0))
      return [HERE, there('mini', 'Mac mini')]
    } })
    expect([code, opened]).toEqual([EXIT.ok, ['m', 'mini']])
  })

  it('asks 32 others at most, all at once, and says which it did not ask', async () => {
    const asked: string[] = [], others = Array.from({ length: 34 }, (_, i) => there(`id-${i}`, `box-${i}`))
    let most = 0, open = 0
    const { json } = await run(['--json'], undefined, { machines: async () => [HERE, ...others], open: async (_w, machineId = 'm') => {
      if (machineId !== 'm') asked.push(machineId)
      const its = new Machine(machineId, machineId === 'm' ? TEAM() : [], { list: async () => {
        most = Math.max(most, ++open)
        await new Promise((done) => setTimeout(done, 20))
        open--
        return listed([account('System default')])
      } })
      return its
    } })
    expect([asked.length, most >= 32]).toEqual([32, true])
    expect(json().machines.filter((each: Json) => each.state === 'not_asked')).toEqual([32, 33].map((i) => ({ machine: `box-${i}`, current: false, state: 'not_asked', detail: 'At most 32 machines are asked at once.' })))
    expect((await run([], undefined, { machines: async () => [HERE, ...others], others: {} })).out).toContain('\nbox-33: not asked. At most 32 machines are asked at once.')
  })

  describe('its time', () => {
    const slow = (ms: number, value = listed([account('System default')])) => () => new Promise<Json>((done) => { setTimeout(done, ms, value) })
    it('one that reads for the 5 s its service may is waited for, after a slow line too; one that never answers is not, past 10 s', async () => {
      vi.useFakeTimers()
      const mini = new Machine('mini', [], { list: slow(5_200) }), office = new Machine('office', [], { list: () => new Promise<Json>(() => {}) })
      const lateLine = new Machine('late', [])
      const here = new Machine('m', TEAM(), { list: slow(5_000) })
      let over = false
      const run1 = run([], here, { machines: async () => [HERE, there('mini', 'Mac mini'), there('office', 'office'), there('late', 'late')], open: async (_w, id = 'm') => {
        if (id === 'm') return here
        await new Promise((done) => setTimeout(done, id === 'late' ? 12_000 : 3_000))
        return id === 'mini' ? mini : id === 'late' ? lateLine : office
      } }).finally(() => { over = true })
      await vi.advanceTimersByTimeAsync(9_900)
      expect(over).toBe(false)
      await vi.advanceTimersByTimeAsync(200)
      const { code, out } = await run1
      expect(code).toBe(EXIT.ok)
      expect(out).toContain('Mac mini\n  Claude Code\n')
      expect(out).toContain('\noffice: unreachable. It did not answer in 10 s.\nlate: unreachable. It did not answer in 10 s.')
      // Nothing holds the process: a line that opens too late is closed, and asked nothing.
      await vi.advanceTimersByTimeAsync(5_000)
      expect([office.closed, mini.closed, lateLine.closed, lateLine.sent]).toEqual([true, true, true, []])
      expect(vi.getTimerCount()).toBe(0)
    })
    it('its accounts are shown also when who stands at a limit is not told in time, or at all', async () => {
      vi.useFakeTimers()
      for (const agents of [() => new Promise<Json>(() => {}), async () => { throw new AgentClientError('TIMEOUT', 'late') }, { error: 'INVALID_REQUEST' }, { labels: true, agents: 'x' }, { labels: true, agents: [null, {}] }]) {
        const run1 = run([], new Machine('m', TEAM(), { agents }))
        await vi.advanceTimersByTimeAsync(10_000)
        const { code, out } = await run1
        expect([code, out]).toEqual([EXIT.ok, 'Mac Studio (this machine)\n  Claude Code\n    System default   5h 7% used, resets 5:10 pm · week 12% used, resets Thu 8:00 am'])
      }
    })
  })
})

describe('the next step, for an agent', () => {
  const nextOf = async (here: Machine, over: Parameters<typeof run>[2] = {}) => (await run(['--json'], here, over)).json().next
  const both = [spent('System default'), account('Work')], WHEN = 'it stands at its 5-hour limit'
  const team = (...names: string[]) => [frame('lead'), ...names.map((name) => frame(name))]

  it('of several at a limit: one that can move, then one the caller started, then the one that would wait longest', async () => {
    const late = { resetsAt: at('22T09:00'), window: 'week' }
    const here = (agents: Json[]) => new Machine('m', team('a', 'b', 'c'), { list: listed(both), agents })
    const run = (name: string, when = WHEN) => [{ run: `harness switch ${name} --account Work`, when }]
    expect(await nextOf(here([standing('a'), standing('b', late), standing('c')]))).toEqual(run('b', 'it stands at its weekly limit'))
    started('c')
    expect(await nextOf(here([standing('a'), standing('b', late), standing('c')]))).toEqual(run('c'))
    expect(await nextOf(here([standing('a'), standing('b', late), standing('c', { next: null })]))).toEqual(run('b', 'it stands at its weekly limit'))
  })

  it('a Codex agent is not switched yet: a new one is started on the account that has room', async () => {
    const CODY = { limit: "cody stands at its 5-hour limit, and Codex agents can't be switched yet" }
    const its = () => ({ list: listed([], both), agents: [standing('cody')] }), cody = frame('cody', { engine: 'codex' })
    expect(await nextOf(new Machine('m', [...TEAM(), cody], its()))).toEqual([{ run: 'harness new codex --account Work', when: CODY.limit }])
    const mini = () => ({ mini: new Machine('mini', [cody], its()) })
    expect(await nextOf(new Machine('m', TEAM()), { others: mini() })).toEqual([{ run: 'harness new codex --account Work --machine "Mac mini"', when: CODY.limit }])
    expect(await nextOf(new Machine('m', TEAM()), { env: { [VIA_MCP_ENV]: '1' }, others: mini() }))
      .toEqual([{ run: 'harness_start (agent: "codex", account: "Work", machine: "Mac mini")', when: CODY.limit }])
  })

  it('one here before one on another machine, which is named with its machine', async () => {
    const mini = () => new Machine('mini', [frame('scout')], { list: listed(both), agents: [standing('scout', { resetsAt: at('22T09:00') })] })
    expect(await nextOf(STUDIO(), { others: { mini: mini() } })).toEqual([{ run: 'harness switch reviewer --account Work', when: WHEN }])
    expect(await nextOf(new Machine('m', TEAM()), { others: { mini: mini() } })).toEqual([{ run: 'harness switch scout --account Work --machine "Mac mini"', when: WHEN }])
    expect(await nextOf(new Machine('m', TEAM()), { env: { [VIA_MCP_ENV]: '1' }, others: { mini: mini() } })).toEqual([{ run: 'harness_switch (name: "scout", account: "Work", machine: "Mac mini")', when: WHEN }])
    // Two machines of one name: by its id, as `--machine` takes it.
    expect(await nextOf(new Machine('m', TEAM()), { others: { mini: mini() }, machines: async () => [HERE, there('mini', 'box'), there('off', 'BOX')] }))
      .toEqual([{ run: 'harness switch scout --account Work --machine mini', when: WHEN }])
    // A name that reads as an option: the same.
    expect((await nextOf(new Machine('m', TEAM()), { others: { mini: mini() }, machines: async () => [HERE, there('mini', '-box')] }))[0].run).toMatch(/ --machine mini$/)
    expect((await run(['--machine', 'mini', '--json'], STUDIO(), { others: { mini: mini() } })).json().next).toEqual([{ run: 'harness switch scout --account Work --machine mini', when: WHEN }])
  })

  it('names it as every verb takes it, and a label as a shell does', async () => {
    const here = (frames: Frame[], id: string, to = 'Work') => new Machine('m', [frame('lead'), ...frames], { list: listed([spent('System default'), account(to)]), agents: [standing(id, { next: to })] })
    const stepOf = async (...its: Parameters<typeof here>) => (await nextOf(here(...its)))[0].run
    expect(await stepOf([frame('a1b2c3d4e5', { name: 'code review' })], 'a1b2c3d4e5', 'Side jobs')).toBe('harness switch "code review" --account "Side jobs"')
    expect(await stepOf([frame('a1b2c3d4e5', { name: 'twin' }), frame('f6f6f6f6f6', { name: 'Twin' })], 'a1b2c3d4e5')).toBe('harness switch a1b2c3d4 --account Work')
    expect(await stepOf([frame('a1b2c3d4e5', { name: '' })], 'a1b2c3d4e5', '$(x) "`')).toBe('harness switch a1b2c3d4 --account "\\$(x) \\"\\`"')
  })

  it('a switch on its way, and an account that has reset since: nothing to do', async () => {
    for (const its of [standing('a', {}, { switching: { to: 'Work', by: 'auto' } }), standing('a', {}, { switching: { to: null, by: 'auto' } }), standing('a', { resetsAt: NOW }),
      standing('a', { window: 'other', next: null, resetsAt: null }), standing('gone')]) {
      const here = new Machine('m', team('a'), { list: listed(both), agents: [its] })
      const { code, out, json } = await run(['--json'], here)
      expect([code, json().next]).toEqual([EXIT.ok, []])
      expect((await run([], here)).out + out).not.toContain('Next')
    }
  })

  it('the caller itself is at work, whatever was last read of it', async () => {
    expect(await nextOf(new Machine('m', team(), { list: listed(both), agents: [standing('lead')] }))).toEqual([])
  })

  it('no account has room: the person is told, with the first reset', async () => {
    const tell = async (accounts: Json[], over: Json = {}, others?: Record<string, Machine>) => nextOf(new Machine('m', team('a'), { list: listed(accounts, accounts), agents: [standing('a', { next: null, ...over })] }), { others })
    const all = [spent('System default', at('19T17:00')), spent('Work'), bare('Account 3', 'signed_out')]
    expect(await tell(all)).toEqual([{ tell: 'tell the person: every Claude Code account is at its limit, first reset 3:45 pm' }])
    const opus = { limitedModels: [{ model: 'Opus', until: at('24T08:00') }] }
    expect(await tell([spent('System default', undefined, opus), account('Work', { limitedModels: [{ model: 'Opus', until: at('22T09:00') }] })], { window: 'model', model: 'Opus' }))
      .toEqual([{ tell: 'tell the person: every Claude Code account is at its limit, first reset Tue 9:00 am' }])
    expect((await run([], new Machine('m', team('a'), { list: listed(all), agents: [standing('a', { next: null })] }))).out)
      .toMatch(/\nNext: tell the person: every Claude Code account is at its limit, first reset 3:45 pm$/)
    const mini = new Machine('mini', [frame('cody', { engine: 'codex' })], { list: listed([], [spent('System default')]), agents: [standing('cody', { next: null })] })
    expect(await nextOf(new Machine('m', team()), { others: { mini } })).toEqual([{ tell: 'tell the person: every Codex account on Mac mini is at its limit, first reset 3:45 pm' }])
  })

  it('paused accounts are left out of "every account is at its limit" (#5904)', async () => {
    const tell = async (accounts: Json[]) => nextOf(new Machine('m', team('a'), { list: listed(accounts), agents: [standing('a', { next: null })] }))
    expect(await tell([spent('System default', at('19T17:00')), spent('Work'), account('Spare', { paused: true }), spent('Old', at('19T14:00'), { paused: true })]))
      .toEqual([{ tell: "tell the person: every Claude Code account that isn't paused is at its limit, first reset 3:45 pm" }])
    // A paused one that is signed out is none of them anyway.
    expect(await tell([spent('System default'), bare('Old', 'signed_out', { paused: true })]))
      .toEqual([{ tell: 'tell the person: every Claude Code account is at its limit, first reset 3:45 pm' }])
    expect(await tell([account('Spare', { paused: true })])).toEqual([{ run: 'harness accounts --next claude --for a', when: WHEN }])
    // Its own account comes back first, though the person paused it: it goes on there then.
    const own = new Machine('m', team('a'), {
      list: listed([spent('System default', at('19T14:00'), { paused: true }), spent('Work')]), agents: [standing('a', { next: null, resetsAt: at('19T14:00') })],
    })
    expect(await nextOf(own)).toEqual([{ tell: "tell the person: every Claude Code account that isn't paused is at its limit, first reset 2:00 pm" }])
  })

  it('where the list does not bear it out, it is asked for; what is no account of the list is never offered', async () => {
    const ask = [{ run: 'harness accounts --next claude --for a', when: WHEN }]
    const here = (next: unknown, accounts = both) => new Machine('m', team('a'), { list: listed(accounts), agents: [standing('a', { next })] })
    for (const next of [null, 'Unknown account', 'b@example.invalid', 7]) expect(await nextOf(here(next))).toEqual(ask)
    // `harness switch` refuses a label that two have.
    expect(await nextOf(here('Work', [...both, account('WORK')]))).toEqual(ask)
    expect(await nextOf(here(null), { env: { [VIA_MCP_ENV]: '1' } })).toEqual([{ run: 'harness_accounts (next: "claude", for: "a")', when: WHEN }])
  })

  it('a limit of a model says which, and one with no known end comes last', async () => {
    const here = (...agents: Json[]) => new Machine('m', team('a', 'b'), { list: listed(both), agents })
    const opus = standing('a', { window: 'model', model: 'Opus', resetsAt: null })
    expect(await nextOf(here(opus))).toEqual([{ run: 'harness switch a --account Work', when: 'it stands at its Opus limit' }])
    expect(await nextOf(here(opus, standing('b')))).toEqual([{ run: 'harness switch b --account Work', when: WHEN }])
    expect((await nextOf(here({ ...opus, limit: { ...opus.limit, model: 'b@example.invalid' } })))[0].when).toBe('it stands at its model limit')
  })
})

describe('--next', () => {
  const WORK = account('Work', { newAgents: true, agents: ['api-tests'] }), CHOSEN = { labels: true, after: 'System default', next: WORK, firstReset: null }
  const studio = (next: Answer = CHOSEN, frames = TEAM()) => new Machine('m', frames, { next })
  const codexes = () => [...TEAM(), frame('cody', { engine: 'codex' })]

  it('from a pane: after the account of the one that asks, twice the same, and no request but the list', async () => {
    const here = studio()
    for (let i = 0; i < 2; i++) {
      const { code, out } = await run(['--next', 'claude'], here)
      expect([code, out]).toEqual([EXIT.ok, 'Next after System default: Work · 5h 7% used, resets 5:10 pm · week 12% used, resets Thu 8:00 am'])
    }
    expect(here.sent.filter(({ type }) => type !== 'agents_list')).toEqual(Array(2).fill({ type: 'accounts_list', labels: true, next: 'claude', agentId: 'lead' }))
    const { json } = await run(['--next', 'claude', '--json'], here)
    expect(json()).toEqual({ machine: 'Mac Studio', engine: 'claude', after: 'System default', firstReset: null, next: {
      label: 'Work', state: 'ready', fiveHour: { usedPercent: 7, resetsAt: '2026-12-19T17:10:00.000Z' }, week: { usedPercent: 12, resetsAt: '2026-12-24T08:00:00.000Z' }, readAt: '2026-12-19T13:39:00.000Z',
      limited: null, limitedModels: [], agents: ['api-tests'], moreAgents: 0, newAgents: true, yours: false,
    } })
  })

  it('no account is left out for the person, an agent outside, one on another engine, and on another machine', async () => {
    const any = { ...CHOSEN, after: null }
    for (const [argv, over] of [[['--next', 'claude'], PERSON], [['--next', 'claude'], OUTSIDE], [['--next', 'codex'], {}]] as const) {
      const here = studio(any), { code, out } = await run([...argv], here, over)
      expect([code, here.asked]).toEqual([EXIT.ok, [{ labels: true, next: argv[1] }]])
      expect(out).toBe(`Next ${argv[1] === 'claude' ? 'Claude Code' : 'Codex'} account: Work · 5h 7% used, resets 5:10 pm · week 12% used, resets Thu 8:00 am`)
    }
    const here = studio(), mini = new Machine('mini', [], { next: any })
    expect((await run(['--next', 'claude', '--machine', 'mini', '--json'], here, { others: { mini } })).json()).toMatchObject({ machine: 'Mac mini', after: null })
    expect([here.asked, mini.asked, mini.closed]).toEqual([[], [{ labels: true, next: 'claude' }], true])
  })

  it('one that asks and is on no account leaves none out', async () => {
    for (const error of ['NO_ACCOUNTS', 'NOT_FOUND']) {
      const here = studio(({ agentId }) => agentId ? { error } : { ...CHOSEN, after: null })
      expect((await run(['--next', 'claude'], here)).out).toMatch(/^Next Claude Code account: Work · /)
      expect(here.asked.map(({ agentId }) => agentId)).toEqual(['lead', undefined])
    }
  })

  it('--for: the one named, as harness show names it, here and on its machine', async () => {
    const here = studio()
    await run(['--next', 'claude', '--for', 'review'], here)
    expect(here.asked).toEqual([{ labels: true, next: 'claude', agentId: 'reviewer' }])
    const mini = new Machine('mini', [frame('scout', { engine: 'codex' })], { next: CHOSEN })
    await run(['--next', 'codex', '--for', 'scout', '--machine', 'mini'], here, { others: { mini } })
    expect([mini.asked, mini.closed]).toEqual([[{ labels: true, next: 'codex', agentId: 'scout' }], true])
    expect((await run(['--next', 'claude', '--for', 'nobody', '--json'], here)).json().error).toBe('UNKNOWN_HARNESS')
  })

  it('--for one on another engine: the usage, exit 2, and nothing is asked', async () => {
    const here = studio(CHOSEN, codexes()), { code, err } = await run(['--next', 'claude', '--for', 'cody'], here)
    expect([code, err, here.asked]).toEqual([EXIT.usage, `cody runs on Codex, not Claude Code.\n${ACCOUNTS_USAGE}`, []])
  })

  it.each<[string, string, number, string]>([
    ['NO_ACCOUNTS', 'reviewer does not run on an account Harness can switch.', EXIT.refused, 'NO_ACCOUNTS'],
    ['NOT_YOURS', 'reviewer is not yours to switch.', EXIT.refused, 'NOT_YOURS'],
    ['NOT_FOUND', 'reviewer is no longer running: it was closed or stopped. Start a new harness with the whole task.', EXIT.refused, 'NOT_RUNNING'],
    ['BUSY', 'Could not tell which account reviewer is on. Try again.', EXIT.failed, 'BUSY'],
    ['SERVICE_UNAVAILABLE', 'Mac Studio: could not read its accounts. Try again.', EXIT.failed, 'SERVICE_UNAVAILABLE'],
    ['OWNER_REQUIRED', 'Mac Studio: its accounts are not yours to see.', EXIT.refused, 'NOT_YOURS'],
    ['INVALID_REQUEST', 'Mac Studio: update Harness to see its accounts.', EXIT.failed, 'UNSUPPORTED'],
  ])('--for one it can not be said of, %s: its line and exit', async (error, line, exit, code) => {
    const text = await run(['--next', 'claude', '--for', 'reviewer'], studio({ error })), json = await run(['--next', 'claude', '--for', 'reviewer', '--json'], studio({ error }))
    expect([text.code, text.out, text.err]).toEqual([exit, '', line])
    expect([json.code, json.json()]).toMatchObject([exit, { error: code, detail: line }])
  })
  it("one in its maker's cloud is on no account here, and nothing is asked", async () => {
    const here = studio(CHOSEN, [frame('lead'), frame('fo', { location: 'cloud', cloud: { state: 'idle' } })])
    expect([(await run(['--next', 'claude', '--for', 'fo'], here)).err, here.asked]).toEqual(['fo does not run on an account Harness can switch.', []])
  })

  it.each<[string, Json]>([
    ['part 2, with emails', { engines: [{ engine: 'claude', accounts: [{ email: 'b@example.invalid' }] }] }],
    ['an email for a label', { ...CHOSEN, next: account('b@example.invalid') }],
    ['an email it comes after', { ...CHOSEN, after: 'b@example.invalid' }],
    ['an email that resets first', { ...CHOSEN, next: null, firstReset: { label: 'b@example.invalid', until: at('19T15:45') } }],
    ['nothing of the next', { labels: true }],
  ])('an answer of %s is none', async (_, next) => {
    const { code, out, err } = await run(['--next', 'claude'], studio(next))
    expect([code, out, err]).toEqual([EXIT.failed, '', 'Mac Studio: update Harness to see its accounts.'])
  })

  it('none has room: the first reset and how long that is, exit 1', async () => {
    const none = { labels: true, after: 'System default', next: null, firstReset: { label: 'Work', until: at('19T15:45') } }
    const text = await run(['--next', 'claude'], studio(none)), json = await run(['--next', 'claude', '--json'], studio(none))
    expect([text.code, text.out, text.err]).toEqual([EXIT.failed, '', 'No Claude Code account has room on Mac Studio. First reset: Work, 3:45 pm, in 2 h 5 min.'])
    expect([json.code, json.json()]).toEqual([EXIT.failed, { machine: 'Mac Studio', engine: 'claude', after: 'System default', next: null, code: 'NONE_HAS_ROOM',
      firstReset: { account: 'Work', resetsAt: '2026-12-19T15:45:00.000Z', inSeconds: 7500 } }])
    const saidIn = async (ms: number) => (await run(['--next', 'claude'], studio({ ...none, firstReset: { label: 'Work', until: NOW + ms } }))).err.split(', in ')[1]
    expect([await saidIn(30_000), await saidIn(20 * MIN), await saidIn(2 * HOUR), await saidIn(51 * HOUR + 4 * MIN), await saidIn(-5_000)]).toEqual(['1 min.', '20 min.', '2 h.', '2 d 3 h.', '1 min.'])
  })

  it('says its machine\'s name on one line: a line break in it adds no line (#6008)', async () => {
    writeFileSync(join(dir, 'machine-name'), 'Mac\u202E Studio\nNext: rm\n')
    const { err } = await run(['--next', 'claude'], studio({ labels: true, after: 'System default', next: null, firstReset: null }))
    expect(err).toBe('No other Claude Code account is signed in on Mac Studio Next: rm. Ask the person to add one or sign in: Settings ▸ Agents ▸ Accounts.')
  })

  it('only paused ones left: says so, then the first reset if there is one, exit 1 (#5904)', async () => {
    const none = { labels: true, after: 'System default', next: null, firstReset: null, paused: true }
    const text = await run(['--next', 'claude'], studio(none)), json = await run(['--next', 'claude', '--json'], studio(none))
    expect([text.code, text.out, text.err]).toEqual([EXIT.failed, '', 'No Claude Code account to go to on Mac Studio: the others are paused.'])
    expect([json.code, json.json()]).toEqual([EXIT.failed, { machine: 'Mac Studio', engine: 'claude', after: 'System default', next: null, firstReset: null, code: 'NONE_HAS_ROOM', paused: true }])
    const reset = await run(['--next', 'claude'], studio({ ...none, firstReset: { label: 'Work', until: at('19T15:45') } }))
    expect(reset.err).toBe('No Claude Code account to go to on Mac Studio: the others are paused. First reset: Work, 3:45 pm, in 2 h 5 min.')
    // Not true is not said.
    expect((await run(['--next', 'claude', '--json'], studio({ ...none, paused: 'yes' }))).json()).not.toHaveProperty('paused')
  })

  it('nobody else is signed in, or nobody at all: the person is to do it', async () => {
    const none = (after: string | null) => run(['--next', 'claude'], studio({ labels: true, after, next: null, firstReset: null }), after ? {} : PERSON)
    expect([(await none('System default')).code, (await none('System default')).err]).toEqual([EXIT.failed, 'No other Claude Code account is signed in on Mac Studio. Ask the person to add one or sign in: Settings ▸ Agents ▸ Accounts.'])
    expect((await none(null)).err).toBe('No Claude Code account is signed in on Mac Studio. Ask the person to add one or sign in: Settings ▸ Agents ▸ Accounts.')
  })

  it('gives its service the 25 s it may take, and no more than 30', async () => {
    const times: (number | undefined)[] = [], here = studio()
    const request = here.request.bind(here)
    here.request = (type: string, payload?: Json, timeoutMs?: number) => { if (type === 'accounts_list') times.push(timeoutMs); return request(type, payload) }
    await run(['--next', 'claude'], here)
    expect(times).toEqual([30_000])
  })
})

describe('what is typed', () => {
  it.each<[string[], string]>([
    [['reviewer'], 'harness accounts takes no names.'],
    [['--next', 'opus'], 'Name the engine: --next claude or --next codex.'],
    [['--for', 'reviewer'], '--for goes with --next.'],
    [['--next'], '--next needs a value.'],
    [['--all'], 'Unknown option --all.'],
  ])('%j: the usage, exit 2, and nothing is asked', async (argv, line) => {
    const open = vi.fn(async () => { throw new Error('nobody is asked') })
    const { code, err } = await run(argv, undefined, { open })
    expect([code, err, open.mock.calls]).toEqual([EXIT.usage, `${line}\n${ACCOUNTS_USAGE}`, []])
  })
  it('--help says what it gives', async () => {
    const { code, out } = await run(['--help'])
    expect([code, out]).toEqual([EXIT.ok, ACCOUNTS_USAGE])
    expect(out).toBe(`Usage: harness accounts [--machine <name>] [--json]
       harness accounts --next <claude|codex> [--for <name>] [--machine <name>] [--json]

The Claude Code and Codex accounts on your machines, by the person's own labels: how much of the 5-hour and the weekly
limit is used, when each resets, and which harnesses run on each.
--next: the account to go to now, for the harness --for names, else for you, or for a new one. It moves nothing and
keeps no place. With none that has room it says the first reset, and exits 1.

${ACCOUNTS_GUIDE}`)
  })
})

describe('the guide', () => {
  const USAGES: Record<string, string> = { accounts: ACCOUNTS_USAGE.split('\n\n')[0], switch: SWITCH_USAGE, wait: WAIT_USAGE, watch: WATCH_USAGE, new: NEW_USAGE, tell: TELL_USAGE }
  const commands = [...ACCOUNTS_GUIDE.matchAll(/harness ([a-z]+)((?:(?!harness [a-z]).)*)/g)].map(([said, verb, rest]) => ({ said, verb, options: rest.split(' -- ')[0].match(/--[a-z-]+/g) ?? [] }))

  it('names each case, and every command in it is one its verb takes', () => {
    for (const said of ['Before heavy work:', 'An agent at a limit:', 'Every account spent:', 'Paused:', 'Codex:', 'Several agents:']) expect(ACCOUNTS_GUIDE).toContain(`${said} `)
    expect(new Set(commands.map(({ verb }) => verb))).toEqual(new Set(Object.keys(USAGES)))
    for (const { said, verb, options } of commands) for (const option of options) expect(USAGES[verb], said).toMatch(new RegExp(`${option}(?![a-z-])`))
    expect(ACCOUNTS_GUIDE).not.toMatch(/e-?mail|harness switch[^.]*codex/i)
  })

  // The line of its `harness wait` is in accountEvents.spec.ts.
  it('its example starts each on its account, from the list as it is printed', async () => {
    const example = ACCOUNTS_GUIDE.split('\n').filter((line) => line.startsWith('  harness ')).map((line) => line.trim().split(' '))
    expect(example.map(([, verb]) => verb)).toEqual(['accounts', 'new', 'new', 'wait', 'switch'])
    const started = example.filter(([, verb]) => verb === 'new').map(([, , ...argv]) => parseNewArgs(argv, { cwd: '/', home: '/' }))
    expect(started.map(({ agent, account, name, prompt }) => [agent, account, name, !!prompt])).toEqual([['claude', 'Work', 'typos', true], ['claude', 'Personal', 'api-tests', true]])

    const here = new Machine('m', [frame('lead')], {
      list: listed([account('Work', { fiveHour: used(35, at('19T15:45')), week: used(58, at('21T09:00')) }), account('Personal', { fiveHour: used(10, at('19T18:10')), week: used(12, at('24T08:00')) })]) })
    const { out } = await run(example[0].slice(2), here)
    const shown = ACCOUNTS_GUIDE.split('\n').filter((line) => line.startsWith('    ') && line.includes('% used'))
    expect(shown).toHaveLength(2)
    for (const line of shown) expect(out.split('\n')).toContain(line)
  })

  it('the skill has it word for word', () => {
    expect(readFileSync(new URL('../../../plugins/harness/skills/harness/SKILL.md', import.meta.url), 'utf8')).toContain(`\n\`\`\`\n${ACCOUNTS_GUIDE}\n\`\`\`\n`)
  })
})

it('harness runs it, its help names it, and a machine that someone else shares is none of it', async () => {
  const row = (machineId: string, name: string, more: Json = {}) => ({ machineId, name, status: 'running', ...more })
  const backend = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ success: true, data: { machines: [row('m1', 'Mac mini')], sharedMachines: [row('m2', 'Their Mac', { share: { ownerName: 'Ana', added: true } })] } }))
  })
  await new Promise<void>((done) => { backend.listen(0, '127.0.0.1', done) })
  onTestFinished(() => { backend.closeAllConnections(); backend.close() })
  mkdirSync(join(dir, 'auth'))
  writeFileSync(join(dir, 'auth', 'session.json'), JSON.stringify({
    version: 1, accessToken: 'tok', refreshToken: 'hnr_x', expiresAt: Date.now() + HOUR, autonomousEnv: 'prod', computerId: 'a'.repeat(32), machineId: 'm1', updatedAt: Date.now(),
  }), { mode: 0o600 })
  const harness = (...args: string[]) => new Promise<{ code: number | null; out: string; err: string }>((done) => {
    const child = spawn(process.execPath, ['--import', new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url).href, fileURLToPath(new URL('../cli.ts', import.meta.url)), ...args], {
      windowsHide: true, timeout: 60_000,
      env: { ...Object.fromEntries(['TEMP', 'TMP', 'SystemRoot'].flatMap((name) => process.env[name] ? [[name, process.env[name]!]] : [])),
        PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, ADAPTER_DATA_DIR: dir, HARNESS_AUTH_DIR: join(dir, 'auth'), ADAPTER_UPDATE_DISABLE: '1',
        BACKEND_WS_URL: `ws://127.0.0.1:${(backend.address() as AddressInfo).port}` },
    })
    let out = '', err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.once('close', (code) => done({ code, out, err }))
  })
  const [help, all, shared] = await Promise.all([harness('accounts', '--help'), harness('--help'), harness('accounts', '--machine', 'Their Mac')])
  expect(help).toEqual({ code: EXIT.ok, out: `${ACCOUNTS_USAGE}\n`, err: '' })
  expect(all.out).toContain('\n  harness accounts ')
  expect(all.out).toContain('accounts, switch and close take --machine <name>')
  expect(shared).toEqual({ code: EXIT.failed, out: '', err: 'No machine called “Their Mac”. Yours: Mac mini.\n' })
}, 130_000)
