import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Asker } from '../core/api.js'
import { startAccounts, type AccountsDeps } from '../services/accounts.js'
import { fakeCore } from '../testing/fakeCore.js'
import { signedOutForTest } from '../testing/agentSettings.js'
import { EXIT, REFUSED_CODES, VIA_MCP_ENV, type ClientDeps } from './commands.js'
import { AgentClientError, openDaemon, type ClientSocket, type Daemon, type Where } from './daemon.js'
import { Ledger, ledgerPath } from './ledger.js'
import type { Frame } from './model.js'
import { SWITCH_USAGE, switchCommand } from './switch.js'

/** The computer's clock: UTC, and 12-hour unless a case says so. */
const clock = vi.hoisted(() => ({ h24: false }))
vi.mock('../cable/dialClock.js', async (original) => ({
  ...await original<typeof import('../cable/dialClock.js')>(), hour24: () => clock.h24, localOffsetMin: () => 0,
}))

type Json = Record<string, unknown>
const NOW = Date.parse('2026-12-19T12:00:00Z')
const RESET = Date.parse('2026-12-19T15:45:00Z')
const EMAIL = 'b@example.invalid'

const frame = (id: string, over: Partial<Frame> = {}): Frame => ({
  id, sessionId: `s-${id}`, name: id, engine: 'claude', status: 'active', activity: { state: 'idle' }, tmuxPane: `%${id}`,
  createdAt: '2026-12-19T10:00:00Z', updatedAt: '2026-12-19T11:59:00Z', ...over,
})

/** A machine whose daemon lists [frames] and gives every switch that [answer]. */
class Machine implements Daemon {
  asked: Json[] = []
  closed = false
  constructor(readonly machineId: string, readonly frames: Frame[], public answer: Json | (() => Json | Promise<Json>) = {}) {}
  async request(type: string, payload: Json = {}): Promise<Json> {
    if (type === 'agents_list') return { agents: this.frames.filter((f) => payload.includeStopped || f.status !== 'stopped') }
    if (type !== 'accounts_switch') return { error: 'UNSUPPORTED' }
    this.asked.push(payload)
    return typeof this.answer === 'function' ? this.answer() : this.answer
  }
  close(): void { this.closed = true }
}

let dir: string, where: Where
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-switch-'))
  writeFileSync(join(dir, 'machine-name'), 'Mac Studio\n')
  where = { port: 1, dataDir: dir, machineId: 'm', harnessPane: true }
  clock.h24 = false
})
afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); signedOutForTest() })

const TEAM = () => [frame('lead'), frame('reviewer'), frame('api-tests', { engine: 'codex' })]
/** `harness switch` run in the pane of `lead`, unless [over] says otherwise: what it printed, and what was asked of whom. */
async function run(argv: string[], answer: Json | (() => Json | Promise<Json>) = {}, over: Partial<ClientDeps> & { frames?: Frame[]; office?: Machine } = {}) {
  const here = new Machine('m', over.frames ?? TEAM(), answer), out: string[] = [], err: string[] = []
  const code = await switchCommand(argv, {
    pane: '%lead', env: {}, where: () => where, now: () => NOW, out: (l) => out.push(l), err: (l) => err.push(l),
    open: async (_where, machineId = 'm') => {
      if (machineId === 'm') return here
      if (machineId !== over.office?.machineId) throw new AgentClientError('NO_PEER_LINK', 'not linked')
      return over.office
    },
    ledger: (d) => new Ledger(ledgerPath(d)),
    machines: async () => [{ machineId: 'm', label: 'Mac Studio', status: 'running', current: true }, { machineId: 'office-id', label: 'Mac mini', status: 'running', current: false }],
    ...over,
  })
  return { code, out: out.join('\n'), err: err.join('\n'), json: () => JSON.parse(out.join('\n')) as Json, asked: here.asked, here }
}
/** The person, at a terminal of no harness. */
const PERSON: Partial<ClientDeps> = { pane: undefined }
const OUTSIDE: Partial<ClientDeps> = { pane: undefined, env: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x' } }

const BOTH = { account: 'Work', from: 'Personal' }
const other = ['reviewer', '--account', 'Work']

describe('what a switch comes to', () => {
  const WAIT = 'harness wait reviewer'
  it.each<[string, Json, string, string, boolean]>([
    ['it works still', { state: 'waiting', ...BOTH }, `reviewer switches to Work when its turn ends, within 30 minutes. To hear how it ended: ${WAIT}`, 'waiting', true],
    ['it asks the person', { state: 'waiting', asks: true, ...BOTH }, `reviewer waits on a choice in its terminal. It switches to Work once the person answers it, within 30 minutes. To hear how it ended: ${WAIT}`, 'waiting', true],
    ['it is over', { state: 'done', ...BOTH }, 'reviewer is on Work now, same conversation.', 'switched', false],
    ['it is not over', { state: 'moving', ...BOTH }, `reviewer is still switching to Work. To hear how it ended: ${WAIT}`, 'switching', true],
    ['it is there', { state: 'already', account: 'Work' }, 'reviewer is already on Work.', 'already_there', false],
  ])('%s: its line, exit 0, and the same as JSON', async (_, answer, line, result, waits) => {
    const text = await run(other, answer), json = await run([...other, '--json'], answer)
    expect([text.code, text.out, text.err]).toEqual([EXIT.ok, line, ''])
    expect([json.code, json.err]).toEqual([EXIT.ok, ''])
    expect(json.json()).toEqual({
      agent: 'reviewer', result, from: answer.from ?? null, account: 'Work', ...(answer.asks ? { asks: true } : {}), ...(waits ? { next: [{ run: WAIT, when: 'to hear how it ended' }] } : {}),
    })
  })

  const stays = (error: string, more: Json = {}): Json => ({ error, ...BOTH, ...more })
  /** The code told, where it isn't the one answered. */
  type Refused = [name: string, answer: Json, line: string, exit: number, code?: string, result?: string]
  const REFUSED: Refused[] = [
    ['no such label', { error: 'UNKNOWN_ACCOUNT' }, 'No Claude Code account has that name on Mac Studio. Run: harness accounts', 1],
    ['two with that label', { error: 'SAME_LABEL' }, 'Two Claude Code accounts have that name on Mac Studio. Ask the person to rename one: Settings ▸ Agents ▸ Accounts.', 5],
    ['signed out', stays('SIGNED_OUT'), 'Work is not signed in with a subscription on Mac Studio. Ask the person: Settings ▸ Agents ▸ Accounts.', 5],
    ['at its limit', stays('NO_ROOM', { resetsAt: RESET }), 'Work is at its limit until 3:45 pm.', 5],
    ['at its limit for days', stays('NO_ROOM', { resetsAt: RESET + 2 * 86_400_000 }), 'Work is at its limit until Mon 3:45 pm.', 5],
    ['at its limit, for nobody knows how long', stays('NO_ROOM'), 'Work is at its limit.', 5],
    ['paused by the person', stays('PAUSED'), 'Work is paused. Choose another account: harness accounts', 5],
    ['unsent text', stays('DRAFT'), 'reviewer has unsent text. Ask the person to send or clear it.', 5],
    ['background commands', stays('COMMANDS', { commands: 2 }), '2 background commands would stop. End them first.', 5],
    ['one background command', stays('COMMANDS', { commands: 1 }), '1 background command would stop. End it first.', 5],
    ['background commands nobody counted', stays('COMMANDS'), 'Background commands would stop. End them first.', 5],
    ['moved a while ago', stays('TOO_SOON', { minutes: 6, ago: 4 }), 'An agent switched reviewer 4 minutes ago. Wait 6 minutes, or ask the person.', 5],
    ['moved long ago', stays('TOO_SOON', { minutes: 1, ago: 9 }), 'An agent switched reviewer 9 minutes ago. Wait 1 minute, or ask the person.', 5],
    ['moved a minute ago', stays('TOO_SOON', { minutes: 9, ago: 1 }), 'An agent switched reviewer 1 minute ago. Wait 9 minutes, or ask the person.', 5],
    ['moved just now', stays('TOO_SOON', { minutes: 10, ago: 0 }), 'An agent switched reviewer just now. Wait 10 minutes, or ask the person.', 5],
    ['held for longer there than here', stays('TOO_SOON', { minutes: 25, ago: 5 }), 'An agent switched reviewer 5 minutes ago. Wait 25 minutes, or ask the person.', 5],
    ["the person's own is under way", stays('ALREADY'), 'reviewer is being switched already.', 5],
    ['two panes', stays('TWO_PANES'), 'reviewer is open in another pane. Close that one first.', 5],
    ['on no account', { error: 'NO_ACCOUNTS' }, 'reviewer does not run on an account Harness can switch.', 5],
    ["a guest's", { error: 'NOT_YOURS' }, 'reviewer is not yours to switch.', 5],
    ['asked by another account', { error: 'OWNER_REQUIRED' }, 'reviewer is not yours to switch.', 5, 'NOT_YOURS'],
    ['asked by a guest', { error: 'GUEST_NOT_ALLOWED', message: 'x' }, 'reviewer is not yours to switch.', 5, 'NOT_YOURS'],
    ['asked by a guest of another harness', { error: 'NOT_YOUR_HARNESS', message: 'x' }, 'reviewer is not yours to switch.', 5, 'NOT_YOURS'],
    ['it came back', stays('WENT_BACK'), 'Work did not start. reviewer is still on Personal, same conversation.', 1, undefined, 'went_back'],
    ['it came back from where nobody can tell', { error: 'WENT_BACK', account: 'Work' }, 'Work did not start. reviewer is still on the account it was on, same conversation.', 1, undefined, 'went_back'],
    ['the lab refused', stays('LAB_REFUSED'), "Claude Code can't continue this conversation on Work. Go back: harness switch reviewer --account Personal", 1],
    ['the lab refused, with a label to be quoted', stays('LAB_REFUSED', { from: 'System default' }), 'Claude Code can\'t continue this conversation on Work. Go back: harness switch reviewer --account "System default"', 1],
    ['the lab refused, with a label a shell would run', stays('LAB_REFUSED', { from: '$(x) "`' }), 'Claude Code can\'t continue this conversation on Work. Go back: harness switch reviewer --account "\\$(x) \\"\\`"', 1],
    ['the lab refused, and it is back where it was', stays('LAB_REFUSED', { back: true }), "Claude Code can't continue this conversation on Work. reviewer is still on Personal, same conversation.", 1],
    ['the lab refused, and nobody can tell where it was', { error: 'LAB_REFUSED', account: 'Work' }, "Claude Code can't continue this conversation on Work. Go back: harness switch reviewer --account <label>", 1],
    ['still working', stays('BUSY'), 'reviewer did not switch: still working. Try when it\'s done.', 1],
    // Never told to answer it itself: a limit's menu can hold a paid choice (#6023).
    ['it asks the person', stays('ASKS'), 'reviewer did not switch: it waits on a choice in its terminal. Ask the person to answer it.', 1],
    ['nobody could look in time', { error: 'BUSY' }, 'reviewer did not switch: still working. Try when it\'s done.', 1],
    ['its turn did not end in 30 minutes', stays('WAITED'), "reviewer did not switch: its turn didn't end in 30 minutes. Try again.", 1],
    ['no disk space', stays('DISK'), 'reviewer did not switch: not enough disk space to switch.', 1],
    ['another copy there', stays('OTHER_COPY'), 'reviewer did not switch: Work already has another copy of this conversation.', 1],
    ['its history on another disk', stays('HISTORY_APART'), 'reviewer did not switch: Work keeps its history on another disk.', 1],
    ['its history not linked yet, or nothing read just now', stays('NOT_READY'), 'reviewer did not switch just now. Try again.', 1],
    ['on an account no one lists', { error: 'HOME_UNKNOWN', account: 'Work' }, "reviewer did not switch: Harness can't tell which account it is on. Ask the person to restart it.", 1],
    ['cancelled', stays('CANCELLED'), 'reviewer did not switch: it was cancelled.', 1],
    ['its login there no longer works', stays('LOGIN_EXPIRED'), 'Work has to be signed in to again on Mac Studio. Ask the person: Settings ▸ Agents ▸ Accounts.', 1],
    ['nobody knows where it is', stays('UNSURE'), "Couldn't switch reviewer to Work. Check the agent.", 1],
    ['its engine ended', stays('STOPPED'), 'reviewer stopped during the switch to Work. Its conversation is kept; the person can resume it.', 1],
    ['it runs no more', { error: 'NOT_FOUND' }, 'reviewer is no longer running: it was closed or stopped. Start a new harness with the whole task.', 5, 'NOT_RUNNING'],
  ]
  it.each(REFUSED)('refused, %s: its line and exit, and the same as JSON', async (_, answer, line, exit, code = String(answer.error), result = 'refused') => {
    const text = await run(other, answer), json = await run([...other, '--json'], answer)
    expect([text.code, text.out, text.err]).toEqual([exit, '', line])
    expect([json.code, json.err, json.json()]).toEqual([exit, '', { agent: 'reviewer', result, from: answer.from ?? null, account: answer.account ?? null, code, detail: line }])
    expect(REFUSED_CODES.has(code)).toBe(exit === EXIT.refused)
  })

  // One line for one state (#6005): an agent at work is told what the dial tells it, and the Desktop and the phone
  // hold their own to the same fixture.
  it("says an agent at work in the dial's words", async () => {
    const { cases } = JSON.parse(readFileSync(new URL('../accounts/__fixtures__/lines.json', import.meta.url), 'utf8')) as
      { cases: { parts: { why?: string }; line: string }[] }
    const dial = cases.find(({ parts }) => parts.why === 'busy')!.line
    expect((await run(other, stays('BUSY'))).err)
      .toBe(`reviewer did not switch: ${dial.replace('The agent is ', '').replace(' · ', '. ')}.`)
  })

  it("names the agent's own engine, and the reset by a 24-hour clock where the computer has one", async () => {
    expect((await run(['api-tests', '--account', 'Work'], { error: 'UNKNOWN_ACCOUNT' })).err).toBe('No Codex account has that name on Mac Studio. Run: harness accounts')
    clock.h24 = true
    expect((await run(other, stays('NO_ROOM', { resetsAt: RESET }))).err).toBe('Work is at its limit until 15:45.')
  })

  it('a Codex agent is switched as a Claude Code one is (#5900): asked for, and its line said', async () => {
    const codex = ['api-tests', '--account', 'Work'], { code, out, asked } = await run(codex, { state: 'done', ...BOTH })
    expect([code, out]).toEqual([EXIT.ok, 'api-tests is on Work now, same conversation.'])
    expect(asked).toEqual([expect.objectContaining({ agentId: 'api-tests', label: 'Work' })])
    expect((await run(codex, { error: 'TWO_PANES', ...BOTH })).err).toBe('api-tests is open in another pane. Close that one first.')
  })

  it("an agent in its maker's cloud is on no account here, and nothing is asked", async () => {
    const cloud = [frame('lead'), frame('fo', { location: 'cloud', cloud: { state: 'idle' } })]
    const { code, err, asked } = await run(['fo', '--account', 'Work'], {}, { frames: cloud })
    expect([code, err, asked]).toEqual([EXIT.refused, 'fo does not run on an account Harness can switch.', []])
  })
})

describe('--now: its turn is stopped for the switch', () => {
  const NOW_ARGV = [...other, '--now']
  const STOPPED = 'reviewer: stopped its turn, now on Work · same conversation'
  const WAITS = '  It is told to go on.'
  it.each<[string, Json, string[], Json]>([
    ['with no commands', {}, [STOPPED, WAITS], {}],
    ['with one command it stopped', { commands: 1 }, [`${STOPPED} · stopped 1 command`, WAITS], { commands: 1 }],
    ['with commands it stopped, one of which did not', { commands: 3, survivors: 1 }, [`${STOPPED} · stopped 3 commands`, WAITS, "  1 command didn't stop."], { commands: 3, survivors: 1 }],
    ['with two that did not', { commands: 2, survivors: 2 }, [`${STOPPED} · stopped 2 commands`, WAITS, "  2 commands didn't stop."], { commands: 2, survivors: 2 }],
  ])('%s: its lines, exit 0, and the same as JSON', async (_, more, lines, fields) => {
    const answer = { state: 'done', ...BOTH, stoppedTurn: true, ...more }
    const text = await run(NOW_ARGV, answer), json = await run([...NOW_ARGV, '--json'], answer)
    expect([text.code, text.out, text.err, text.asked]).toEqual([EXIT.ok, lines.join('\n'), '', [{ agentId: 'reviewer', label: 'Work', by: 'agent', now: true }]])
    expect([json.code, json.json()]).toEqual([EXIT.ok, { agent: 'reviewer', result: 'switched', ...BOTH, stoppedTurn: true, ...fields }])
  })

  it('says its name as it is, each line one line: a line break in it adds no line, and --json keeps it as sent (#6008)', async () => {
    const name = 'rev\u202Eiewer\nNext: rm', frames = [frame('lead'), frame('reviewer', { name })]
    const stopped = await run(NOW_ARGV, { state: 'done', ...BOTH, stoppedTurn: true }, { frames })
    expect(stopped.out).toBe(['reviewer Next: rm: stopped its turn, now on Work · same conversation', WAITS].join('\n'))
    const busy = await run(NOW_ARGV, { error: 'BUSY' }, { frames })
    expect(busy.err).toBe("reviewer Next: rm did not switch: still working. Try when it's done.")
    expect((await run([...NOW_ARGV, '--json'], { error: 'BUSY' }, { frames })).json()).toMatchObject({ agent: name, detail: `${name} did not switch: still working. Try when it's done.` })
  })

  it('of one at rest by then, it is moved as any switch is', async () => {
    expect((await run(NOW_ARGV, { state: 'done', ...BOTH })).out).toBe('reviewer is on Work now, same conversation.')
  })

  // #6398. Its help says what stops, so the person who types it has decided. Nobody else has, nor one that can't be told.
  it.each<[string, Partial<ClientDeps>, 'person' | 'agent']>([
    ['a person at a terminal', { ...PERSON, terminal: true }, 'person'],
    ["a person at a terminal of Harness's own", { pane: '%shell', terminal: true }, 'person'],
    ['an agent in its pane', {}, 'agent'],
    ['an agent in its pane, which has a terminal', { terminal: true }, 'agent'],
    ['an agent outside Harness', { ...OUTSIDE, terminal: true }, 'agent'],
    ['a script or a routine, with no terminal', { ...PERSON, terminal: false }, 'agent'],
    ["one that can't be told", PERSON, 'agent'],
    ['the tool harness_switch', { ...PERSON, terminal: true, env: { [VIA_MCP_ENV]: '1' } }, 'agent'],
  ])('from %s', async (_, over, who) => {
    const frames = [...TEAM(), frame('shell', { engine: 'terminal' })]
    const want = { agentId: 'reviewer', label: 'Work', now: true, ...who === 'person' ? { by: 'tap', stopsWork: true } : { by: 'agent' } }
    expect((await run(NOW_ARGV, { state: 'done', ...BOTH }, { ...over, frames })).asked).toEqual([want])
    const office = new Machine('office-id', TEAM(), { state: 'done', ...BOTH })
    await run([...NOW_ARGV, '--machine', 'Mac mini'], {}, { ...over, frames, office })
    expect(office.asked).toEqual([want])
    // Without --now it is what it was.
    const [plain] = (await run(other, { state: 'done', ...BOTH }, { ...over, frames })).asked
    expect(plain).not.toHaveProperty('stopsWork')
  })

  it.each<[string, Json]>([['two commands', { commands: 2 }], ["what can't be counted", {}]])(
    'refused with %s: it says that the person can press Now', async (_, more) => {
      const text = await run(NOW_ARGV, { error: 'COMMANDS', ...BOTH, ...more }), json = await run([...NOW_ARGV, '--json'], { error: 'COMMANDS', ...BOTH, ...more })
      expect([text.code, text.out, json.json()]).toEqual([EXIT.refused, '', expect.objectContaining({ result: 'refused', code: 'COMMANDS', detail: text.err })])
      expect(text.err).toMatch(/ackground command/)
      expect(text.err).toMatch(/the person can press Now/)
    })

  const LOST = 'A waiting message was lost.', NOT_RUN = 'A waiting command was not run.'
  it.each<[Json, string[]]>([
    [{ messageLost: true }, [LOST]], [{ commandNotRun: true }, [NOT_RUN]], [{ messageLost: true, commandNotRun: true }, [LOST, NOT_RUN]], [{}, []],
    [{ survivors: 2 }, ["2 commands didn't stop."]],
  ])('one with %j of what waited in its queue: a line for each, and the same in the JSON', async (unsent, lines) => {
    const answer = { state: 'done', ...BOTH, ...unsent }, person = { ...PERSON, terminal: true }
    const { code, out } = await run(NOW_ARGV, answer, person)
    expect([code, out.split('\n').map((line) => line.trim()).filter((line) => !line.startsWith('reviewer'))]).toEqual([EXIT.ok, lines])
    expect((await run([...NOW_ARGV, '--json'], answer, person)).json()).toEqual({ agent: 'reviewer', result: 'switched', ...BOTH, ...unsent })
  })

  it('one that went back says the same, on its one line', async () => {
    const answer = { error: 'WENT_BACK', ...BOTH, commands: 2, survivors: 1, messageLost: true, commandNotRun: true }, person = { ...PERSON, terminal: true }
    const { code, err } = await run(NOW_ARGV, answer, person)
    expect([code, err]).toEqual([1, `Work did not start. reviewer is still on Personal, same conversation. 1 command didn't stop. ${LOST} ${NOT_RUN}`])
    expect((await run([...NOW_ARGV, '--json'], answer, person)).json()).toMatchObject({ result: 'went_back', survivors: 1, messageLost: true, commandNotRun: true })
  })

  it('is no agent\'s for itself, by no name or by its own: nothing is sent', async () => {
    const LINE = '--now is for another agent: your own switch happens when your turn ends.'
    for (const name of [[], ['lead']]) {
      const text = await run([...name, '--account', 'Work', '--now']), json = await run([...name, '--account', 'Work', '--now', '--json'])
      expect([text.code, text.out, text.err, text.asked]).toEqual([EXIT.usage, '', LINE, []])
      expect([json.json(), json.asked]).toEqual([{ agent: 'lead', result: 'refused', from: null, account: null, code: 'NOW_ON_SELF', detail: LINE }, []])
    }
  })
})

describe('a machine with an older Harness', () => {
  const UPDATE = 'Update Harness on Mac Studio to switch accounts.'
  it.each<[string, Json]>([
    ['it knows no such request', { error: 'UNSUPPORTED' }],
    ['part 2, which reads no label', { error: 'INVALID_REQUEST' }],
    ['a tap taken', { ok: true }],
    ['a switch asked for by an id', { state: 'waiting' }],
    ['a code of its own', { error: 'ALREADY_ON' }],
    ['a name every object has', { error: 'constructor' }],
    ['a state of another time', { state: 'queued', account: 'Work' }],
    ['a refusal without its account', { error: 'NO_ROOM', resetsAt: RESET }],
    ['a hold without its minutes', { error: 'TOO_SOON', ...BOTH, ago: 4 }],
    ['a hold of nobody knows when', { error: 'TOO_SOON', ...BOTH, minutes: 6 }],
    ['an account by its email', { state: 'done', account: EMAIL }],
    ['an account by what is no label', { error: 'NO_ROOM', account: 'Work\u001b[2J' }],
    ['nothing', {}],
  ])('%s: it is to be updated', async (_, answer) => {
    const text = await run(other, answer), json = await run([...other, '--json'], answer)
    expect([text.code, text.out, text.err]).toEqual([EXIT.failed, '', UPDATE])
    expect(json.json()).toEqual({ agent: 'reviewer', result: 'refused', from: null, account: null, code: 'UNSUPPORTED', detail: UPDATE })
  })

  it('a Harness there whose core moves nobody yet: the same line, with what is known', async () => {
    const { code, json } = await run([...other, '--json'], { error: 'UNSUPPORTED', ...BOTH })
    expect([code, json()]).toEqual([EXIT.failed, { agent: 'reviewer', result: 'refused', from: 'Personal', account: 'Work', code: 'UNSUPPORTED', detail: UPDATE }])
  })

  it('part 2 itself, whose switch reads no label, moves nothing when asked by one', async () => {
    const restart = vi.fn(), look = vi.fn(), OWNER: Asker = { local: true, owner: true }
    const rows = vi.fn(async () => [])
    const service = startAccounts(fakeCore({ dataDir: dir }), {
      home: join(dir, 'home'), now: () => NOW, env: async () => ({ PATH: '' }), rows, machines: async () => [],
      codexUpdate: { skipped: async () => {}, resumed: async () => {} },
      door: { restart, look } as unknown as AccountsDeps['door'], local: async () => { throw new Error('no line') },
    } as Partial<AccountsDeps>)
    await vi.waitFor(() => expect(rows).toHaveBeenCalled())
    rows.mockClear()
    for (const name of [[], ['reviewer']]) {
      const here: { asked: Json[] } = { asked: [] }
      const { code, err } = await run([...name, '--account', 'Work'], undefined, { open: async () => ({
        machineId: 'm', close: () => {}, request: async (type, payload = {}) => {
          if (type === 'agents_list') return { agents: TEAM() }
          here.asked.push(payload)
          // What part 2's handler reads of it: everything but the label it never heard of.
          const { label: _, ...rest } = payload
          return await service.accounts_switch(rest, OWNER) as Json
        },
      }) })
      expect([code, err, here.asked.length]).toEqual([EXIT.failed, UPDATE, 1])
    }
    expect([restart, look, rows].map((each) => each.mock.calls)).toEqual([[], [], []])
  })
})

describe('a service that could not answer', () => {
  it.each([
    ['SERVICE_UNAVAILABLE', 'Harness did not answer accounts_switch in time. Try again.'],
    ['INTERNAL', 'Could not switch reviewer.'],
    ['SERVICE_FAILED', 'Could not switch reviewer.'],
  ])("%s: said as today's verbs say it, and no update is asked for", async (error, line) => {
    const text = await run(other, { error }), json = await run([...other, '--json'], { error })
    expect([text.code, text.out, text.err]).toEqual([EXIT.failed, '', line])
    expect([json.code, json.json()]).toEqual([EXIT.failed, { error, detail: line }])
  })

  /** The daemon's side of a real line: it answers the switch [ms] after it was asked. */
  const line = (ms: number, sent: Json[]): ClientSocket => {
    const socket = new EventEmitter(), say = (type: string, payload: Json): void => { socket.emit('message', JSON.stringify({ type, payload }), false) }
    setTimeout(() => socket.emit('open'))
    return Object.assign(socket, { close: () => {}, send: (text: string) => {
      const { type, payload } = JSON.parse(text) as { type: string; payload: Json }
      sent.push({ type, ...payload })
      if (type === 'machine_select') say('connected', {})
      else if (type === 'agents_list') say(`${type}_result`, { requestId: payload.requestId, agents: TEAM() })
      else setTimeout(() => say(`${type}_result`, { requestId: payload.requestId, state: 'moving', ...BOTH }), ms)
    } }) as unknown as ClientSocket
  }
  it.each([['here', []], ['on another machine', ['--machine', 'Mac mini']]])('%s, an answer that takes the 25 s the service may is waited for, and one that never comes is not', async (_, machine) => {
    vi.useFakeTimers()
    for (const [ms, code, said] of [[25_500, EXIT.ok, 'reviewer is still switching to Work.'], [60_000, EXIT.failed, 'Harness did not answer accounts_switch in time. Try again.']] as const) {
      const sent: Json[] = []
      const over = run([...other, ...machine], {}, { open: (at, machineId) => openDaemon(at, machineId, () => line(ms, sent)) })
      // The lines open first, each a moment after the other.
      await vi.advanceTimersByTimeAsync(10)
      await vi.advanceTimersByTimeAsync(ms)
      const { code: exit, out, err } = await over
      expect([exit, `${out}${err}`.slice(0, said.length)]).toEqual([code, said])
      expect(sent.filter(({ type }) => type === 'machine_select').map(({ machineId }) => machineId)).toEqual(machine.length ? ['m', 'office-id'] : ['m'])
    }
  })
})

describe('who asks for whom', () => {
  const SELF = 'Switches to Work when this turn ends, in the same conversation. Then you are told to go on.'
  it('an agent with no name, and by its own: itself, at the end of this turn', async () => {
    for (const name of [[], ['lead'], ['LEAD']]) {
      const { code, out, asked } = await run([...name, '--account', 'Work'], { state: 'waiting', ...BOTH })
      expect([code, out, asked]).toEqual([EXIT.ok, SELF, [{ agentId: 'lead', label: 'Work', by: 'agent', self: true }]])
    }
    expect((await run(['--account', 'Work', '--json'], { state: 'waiting', ...BOTH })).json()).toEqual({ agent: 'lead', result: 'waiting', from: 'Personal', account: 'Work' })
  })
  it('to an account with a `=` in its label, however the option is written, as on a machine with one', async () => {
    for (const option of [['--account', 'Work=2'], ['--account=Work=2'], ['--account=Work=2', '--machine=m']]) {
      expect((await run(['reviewer', ...option], { state: 'done', ...BOTH, account: 'Work=2' })).asked).toEqual([{ agentId: 'reviewer', label: 'Work=2', by: 'agent' }])
    }
    expect((await run(['reviewer', '--account=Work', '--machine=Mac=mini'])).err).toContain('Mac=mini')
  })
  it('its own switch that is under way is never one to wait for: its turn would not end', async () => {
    const { out } = await run(['--account', 'Work'], { state: 'moving', ...BOTH })
    expect(out).toBe(SELF)
    expect((await run(['--account', 'Work', '--json'], { state: 'moving', ...BOTH })).json()).toMatchObject({ result: 'waiting' })
  })
  it('a refusal of itself names it as of any other', async () => {
    expect((await run(['--account', 'Work'], { error: 'DRAFT', ...BOTH })).err).toBe('lead has unsent text. Ask the person to send or clear it.')
  })

  it('another agent: by an agent, in a pane or outside Harness; by a person at a terminal: a tap', async () => {
    expect((await run(other)).asked).toEqual([{ agentId: 'reviewer', label: 'Work', by: 'agent' }])
    expect((await run(other, {}, OUTSIDE)).asked).toEqual([{ agentId: 'reviewer', label: 'Work', by: 'agent' }])
    expect((await run(other, {}, PERSON)).asked).toEqual([{ agentId: 'reviewer', label: 'Work', by: 'tap' }])
  })

  const NOBODY = 'You are not in a Harness pane. Name an agent: harness switch <name> --account <label>'
  it.each<[string, Partial<ClientDeps>]>([
    ['a plain terminal', PERSON], ['an agent outside Harness', OUTSIDE], ['a pane whose agent is gone', { pane: '%gone' }],
  ])('no name in %s: nobody is meant, and nothing is sent', async (_, over) => {
    const text = await run(['--account', 'Work'], {}, over), json = await run(['--account', 'Work', '--json'], {}, over)
    expect([text.code, text.out, text.err, text.asked]).toEqual([EXIT.usage, '', NOBODY, []])
    expect([json.code, json.json(), json.asked]).toEqual([EXIT.usage, { agent: null, result: 'refused', from: null, account: null, code: 'NOT_IN_PANE', detail: NOBODY }, []])
  })
  it("what is left of an agent that is gone may move nobody, as it may close nobody", async () => {
    const { code, err, asked } = await run([...other, '--json'], {}, { pane: '%gone' })
    expect([code, err, asked]).toEqual([EXIT.refused, '', []])
    expect((await run(other, {}, { pane: '%gone' })).err).toContain("This pane's harness is no longer running")
  })

  it("a name two have, and a name nobody has: today's refusals, with nothing sent", async () => {
    const two = [frame('lead'), frame('one', { name: 'twin' }), frame('two', { name: 'twin' })]
    const twin = await run(['twin', '--account', 'Work', '--json'], {}, { frames: two })
    expect([twin.code, twin.json().error, twin.asked]).toEqual([EXIT.failed, 'AMBIGUOUS', []])
    const none = await run(['nobody', '--account', 'Work', '--json'])
    expect([none.code, none.json().error, none.asked]).toEqual([EXIT.failed, 'UNKNOWN_HARNESS', []])
  })
})

describe('an agent on another machine', () => {
  const office = (answer: Json, frames = [frame('scout', { tmuxPane: '%lead' })]) => new Machine('office-id', frames, answer)
  const away = ['scout', '--account', 'Work', '--machine', 'Mac mini']
  it('is asked of that machine and of no other, and the next step finds it there', async () => {
    const there = office({ state: 'waiting', ...BOTH }), { code, out, asked } = await run(away, {}, { office: there })
    expect([code, asked, there.asked, there.closed]).toEqual([EXIT.ok, [], [{ agentId: 'scout', label: 'Work', by: 'agent' }], true])
    expect(out).toBe('scout switches to Work when its turn ends, within 30 minutes. To hear how it ended: harness wait scout --machine "Mac mini"')
    expect((await run(away, {}, { office: office({ error: 'UNKNOWN_ACCOUNT' }) })).err).toBe('No Claude Code account has that name on Mac mini. Run: harness accounts')
    expect((await run(away, {}, { office: office({ error: 'LAB_REFUSED', ...BOTH }) })).err)
      .toBe("Claude Code can't continue this conversation on Work. Go back: harness switch scout --account Personal --machine \"Mac mini\"")
    expect((await run(away, {}, { office: office({ error: 'UNSUPPORTED' }) })).err).toBe('Update Harness on Mac mini to switch accounts.')
  })
  it('is found by its starter with no machine named, and the next step names its machine', async () => {
    const there = office({ state: 'moving', ...BOTH })
    new Ledger(ledgerPath(dir)).append({ at: NOW, depth: 1, by: { machineId: 'm', agentId: 'lead', name: 'lead', engine: 'claude' }, child: { machineId: 'office-id', agentId: 'scout', name: 'scout' } })
    const { out } = await run(['scout', '--account', 'Work'], {}, { office: there })
    expect(out).toBe('scout is still switching to Work. To hear how it ended: harness wait scout --machine office-id')
    expect(there.closed).toBe(true)
  })
  it('with the id of the one that asks is another agent', async () => {
    const there = office({ state: 'done', ...BOTH }, [frame('lead')])
    await run(['lead', '--account', 'Work', '--machine', 'Mac mini'], {}, { office: there })
    expect(there.asked).toEqual([{ agentId: 'lead', label: 'Work', by: 'agent' }])
  })
  it('has to be named: nobody is on another machine than their own', async () => {
    const there = office({}), { code, err, asked } = await run(['--account', 'Work', '--machine', 'Mac mini'], {}, { office: there })
    expect([code, err, asked, there.asked]).toEqual([EXIT.usage, `Name the harness to switch on Mac mini.\n${SWITCH_USAGE}`, [], []])
    // This one, by its own name, is no other.
    expect((await run(['--account', 'Work', '--machine', 'Mac Studio'])).asked).toMatchObject([{ self: true }])
  })
})

describe('the next step works as printed', () => {
  const waits = async (name: string, frames: Frame[], over: Partial<ClientDeps> = {}) =>
    (await run([name, '--account', 'Work'], { state: 'waiting', ...BOTH }, { frames: [frame('lead'), ...frames], ...over })).out.split('To hear how it ended: ')[1]
  it('a name with a space is quoted, and a sentence is its id, as of every verb', async () => {
    expect(await waits('code review', [frame('a1b2c3d4e5', { name: 'code review' })])).toBe('harness wait "code review"')
    expect(await waits('so we', [frame('a1b2c3d4e5', { name: 'so we have built harness web, and' })])).toBe('harness wait a1b2c3d4')
  })
  it('one named by its id, as two have its name, is not called by that name', async () => {
    expect(await waits('a1b2c3', [frame('a1b2c3d4e5', { name: 'twin' }), frame('f6f6f6f6f6', { name: 'twin' })])).toBe('harness wait a1b2c3d4')
  })
  it('is a tool to an agent that has only those', async () => {
    const env = { [VIA_MCP_ENV]: '1' }
    expect(await waits('code review', [frame('a', { name: 'code review' })], { env })).toBe('harness_wait (names: "code review")')
    expect((await run(other, { error: 'UNKNOWN_ACCOUNT' }, { env })).err).toBe('No Claude Code account has that name on Mac Studio. Run: harness_accounts')
    expect((await run(other, { error: 'LAB_REFUSED', account: 'Work', from: 'System default' }, { env })).err)
      .toBe('Claude Code can\'t continue this conversation on Work. Go back: harness_switch (name: "reviewer", account: "System default")')
    expect((await run(['--account', 'Work'], {}, { env, pane: undefined })).err).toBe('You are not in a Harness pane. Name an agent: harness_switch (name: "<name>", account: "<label>")')
    const there = new Machine('office-id', [frame('scout')], { state: 'waiting', ...BOTH })
    expect((await run(['scout', '--account', 'Work', '--machine', 'Mac mini'], {}, { env, office: there })).out).toMatch(/harness_wait \(names: "scout", machine: "Mac mini"\)$/)
  })
})

describe('what is typed', () => {
  const LABEL = "Use the account's label, never its email. Run: harness accounts"
  it('an email is refused before anyone is asked, and is in no word of it', async () => {
    const open = vi.fn(async () => { throw new Error('nobody is asked') })
    for (const typed of [['--account', EMAIL], [`--account=${EMAIL}`], ['reviewer', '--account', ` ${EMAIL} `], ['--account', '@work']]) {
      const text = await run(typed, {}, { open }), json = await run([...typed, '--json'], {}, { open })
      expect([text.code, text.out, text.err]).toEqual([EXIT.failed, '', LABEL])
      expect([json.code, json.err, json.json()]).toEqual([EXIT.failed, '', { agent: null, result: 'refused', from: null, account: null, code: 'UNKNOWN_ACCOUNT', detail: LABEL }])
    }
    expect(open).not.toHaveBeenCalled()
  })
  it('a label that no account has is in no word of the answer', async () => {
    for (const json of [[], ['--json']]) {
      const { out, err } = await run(['reviewer', '--account', 'Grandma', ...json], { error: 'UNKNOWN_ACCOUNT' })
      expect(out + err).not.toContain('Grandma')
    }
  })
  it('no account, an empty one, and two names: the usage, exit 2, with nothing sent', async () => {
    for (const [argv, line] of [[['reviewer'], 'Name the account: --account <label>.'], [['--account', ' '], 'Name the account: --account <label>.'], [['a', 'b', '--account', 'Work'], 'Switch one harness at a time.']] as const) {
      const { code, err, asked } = await run([...argv])
      expect([code, err, asked]).toEqual([EXIT.usage, `${line}\n${SWITCH_USAGE}`, []])
    }
  })
  it('--help says what it does, and what the labs may make of it', async () => {
    const { code, out, asked } = await run(['--help'])
    expect([code, out, asked]).toEqual([EXIT.ok, SWITCH_USAGE, []])
    const start = `Usage: harness switch [<name>] --account <label> [--now] [--machine <name>] [--json]

Moves a Claude Code or Codex agent to another of the person's accounts on its machine: same pane, same conversation.
With no name, you: it happens when this turn ends. Labels: harness accounts.
`
    const end = `
Anthropic or OpenAI may see moving at a limit as avoiding it, and lock an account.`
    expect([out.startsWith(start), out.endsWith(end)]).toEqual([true, true])
    // Between them, what the person who types --now agrees to (#6398): its work stops, and what is typed there is gone.
    const now = out.slice(start.length, -end.length)
    for (const says of [/^--now /, /\bstops\b/i, /\btext\b[^.]*\blost\b/i]) expect(now).toMatch(says)
  })
})

it('harness runs it, and its help names it', () => {
  const harness = (...args: string[]) => spawnSync(process.execPath, ['--import', fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url)), fileURLToPath(new URL('../cli.ts', import.meta.url)), ...args], {
    encoding: 'utf8', timeout: 60_000, windowsHide: true,
    env: { ...Object.fromEntries(['TEMP', 'TMP', 'SystemRoot'].flatMap((name) => process.env[name] ? [[name, process.env[name]!]] : [])),
      PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, ADAPTER_DATA_DIR: dir, ADAPTER_UPDATE_DISABLE: '1' },
  })
  const help = harness('switch', '--help')
  expect([help.status, help.stdout, help.stderr]).toEqual([EXIT.ok, `${SWITCH_USAGE}\n`, ''])
  expect(harness('--help').stdout).toContain('\n  harness switch [<name>] --account <label>\n')
}, 130_000)
