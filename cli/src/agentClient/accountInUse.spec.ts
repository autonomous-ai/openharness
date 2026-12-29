import { describe, expect, it } from 'vitest'
import { accountByLabel, accountInUse } from './accountInUse.js'
import { AgentClientError } from './daemon.js'

type Json = Record<string, unknown>

const WORK = '/home/ada/.harness/claude-profiles/1', TEAM = '/home/ada/.harness/codex-profiles/2'
/** What the service answers (services/accounts.ts `newAgents`). */
const engines = (claude: Json, codex: Json = { newAgentsHome: null }) =>
  ({ engines: [{ engine: 'claude', newAgents: 'c1', ...claude }, { engine: 'codex', newAgents: 'x1', ...codex }] })

/** A machine that gives [answer], and what it was asked. */
function machine(answer: Json | (() => Promise<Json>)) {
  const asked: unknown[][] = []
  return { asked, request: async (...args: unknown[]): Promise<Json> => { asked.push(args); return typeof answer === 'function' ? answer() : answer } }
}

/** A clock that only the waits move. */
function clock() {
  let at = 0
  const waits: number[] = []
  return { waits, now: () => at, sleep: async (ms: number) => { waits.push(ms); at += ms }, takes: (ms: number) => { at += ms } }
}
/** A machine that gives each of [answers] in its turn, and the last one from then on. */
const inTurn = (...answers: Json[]) => machine(async () => answers.length > 1 ? answers.shift()! : answers[0])
const DOWN = { error: 'SERVICE_UNAVAILABLE' }, LINE = { error: 'E2EE_REQUIRED' }

describe('the account in use', () => {
  it('is its engine\'s, in the field agent_create takes, asked once and for 10 s at most', async () => {
    const both = machine(engines({ newAgentsHome: WORK }, { newAgentsHome: TEAM }))
    expect(await accountInUse(both, 'claude', clock())).toEqual({ claudeHome: WORK })
    expect(await accountInUse(both, 'codex', clock())).toEqual({ codexHome: TEAM })
    expect(both.asked).toEqual([['accounts_list', { newAgents: true }, 10_000], ['accounts_list', { newAgents: true }, 10_000]])
  })

  it('is no folder for System default', async () => {
    const codexPicked = machine(engines({ newAgentsHome: null }, { newAgentsHome: TEAM }))
    expect(await accountInUse(codexPicked, 'claude', clock())).toEqual({})
  })

  it('asks nothing for an engine with no accounts', async () => {
    const any = machine(engines({ newAgentsHome: WORK }))
    for (const engine of ['opencode', 'openclaw', 'terminal', 'devin-cloud', 'toString']) expect(await accountInUse(any, engine, clock())).toEqual({})
    expect(any.asked).toEqual([])
  })

  it.each<[string, Json | (() => Promise<Json>)]>([
    ['an older Harness', { error: 'UNSUPPORTED' }],
    ['an older one whose line takes no such request', { error: 'E2EE_REQUIRED' }],
    ['someone else\'s machine', { error: 'OWNER_REQUIRED' }],
  ])('is System default with %s, which has none to tell', async (_, answer) => {
    expect(await accountInUse(machine(answer), 'claude', clock())).toEqual({})
  })

  it.each<[string, Json | (() => Promise<Json>)]>([
    ['a service that is down', { error: 'SERVICE_UNAVAILABLE' }],
    ['accounts it can\'t read', { error: 'INTERNAL' }],
    ['no answer in time', async () => { throw new Error(`no answer about ${WORK}`) }],
    ['another engine\'s alone', { engines: [{ engine: 'codex', newAgents: 'x1', newAgentsHome: TEAM }] }],
    ['an answer of another shape', { engines: 'none' }],
    ['rows of another shape', { engines: [null, 'claude', { engine: 'claude', newAgentsHome: 7 }] }],
    ['a row that says nothing of it', { engines: [{ engine: 'claude', newAgents: 'c1' }] }],
  ])('is not known with %s', async (_, answer) => {
    expect(await accountInUse(machine(answer), 'claude', clock())).toBeNull()
  })

  it.each<[string, Json, string]>([
    ['by its name', { name: 'Work', number: 1 }, 'Work'],
    ['by its number, with no name', { name: null, number: 2 }, 'Account 2'],
    ['by its number, never a name that holds an email', { name: 'Mine (ada@example.invalid)', number: 3 }, 'Account 3'],
    ['by its number, never a name a terminal would act on', { name: '\u001b[2J', number: 4 }, 'Account 4'],
  ])('whose folder is gone holds the start, %s', async (_, said, label) => {
    await expect(accountInUse(machine(engines({ missing: true, ...said })), 'claude', clock())).rejects.toThrow(new Error(`${label}'s folder is gone. Choose another account.`))
    // The other engine's account is there.
    expect(await accountInUse(machine(engines({ missing: true, ...said }, { newAgentsHome: TEAM })), 'codex', clock())).toEqual({ codexHome: TEAM })
  })

  it('is asked for again after 1, 3 and 5 s while its service starts, and no more once it is told', async () => {
    for (const [answers, waits] of [[[], []], [[DOWN], [1_000]], [[DOWN, { error: 'INTERNAL' }, DOWN], [1_000, 3_000, 5_000]]] as const) {
      const time = clock(), starting = inTurn(...answers, engines({ newAgentsHome: WORK }))
      expect(await accountInUse(starting, 'claude', time)).toEqual({ claudeHome: WORK })
      expect(time.waits).toEqual(waits)
      // What is left of the 10 s is all that each has.
      expect(starting.asked.map(([, , ms]) => ms)).toEqual([10_000, 9_000, 6_000, 1_000].slice(0, waits.length + 1))
    }
  })

  it('is given up after 10 s, the asks included', async () => {
    const down = clock(), asked = machine(DOWN)
    expect(await accountInUse(asked, 'claude', down)).toBeNull()
    expect([asked.asked.length, down.waits]).toEqual([4, [1_000, 3_000, 5_000]])
    const slow = clock(), each = machine(async () => { slow.takes(3_500); return DOWN })
    expect(await accountInUse(each, 'claude', slow)).toBeNull()
    expect([each.asked.map(([, , ms]) => ms), slow.waits]).toEqual([[10_000, 5_500], [1_000]])
  })

  it('is asked for once more, at once, where the line changed under the question', async () => {
    const time = clock(), changed = inTurn(LINE, engines({ newAgentsHome: WORK }))
    expect(await accountInUse(changed, 'claude', time)).toEqual({ claudeHome: WORK })
    const older = machine(LINE)
    expect(await accountInUse(older, 'claude', time)).toEqual({})
    expect([changed.asked.length, older.asked.length, time.waits]).toEqual([2, 2, []])
  })

  it('is asked for once where there is none to tell, or the line went', async () => {
    const time = clock()
    for (const answer of [{ error: 'UNSUPPORTED' }, { error: 'OWNER_REQUIRED' }, async () => { throw new Error('The connection closed.') }]) {
      const one = machine(answer)
      await accountInUse(one, 'claude', time)
      expect([one.asked.length, time.waits]).toEqual([1, []])
    }
  })
})

describe('the account of a label', () => {
  const at = { machine: 'Mac Studio', by: 'tap' as const, env: {}, now: () => 0, sleep: async () => {} }
  const UPDATE = 'Update Harness on Mac Studio to switch accounts.', UNREAD = 'Couldn\'t read the accounts on Mac Studio. Try again.'

  it('is asked of the machine by its label, for as long as the core waits for one to be read, and is its folder', async () => {
    const claude = machine({ labels: true, account: 'Work', claudeHome: WORK }), codex = machine({ labels: true, account: 'Team 🦊', codexHome: TEAM })
    expect(await accountByLabel(claude, 'claude', 'wORK', at)).toEqual({ claudeHome: WORK })
    expect(await accountByLabel(codex, 'codex', 'Team 🦊', at)).toEqual({ codexHome: TEAM })
    expect([...claude.asked, ...codex.asked]).toEqual([
      ['accounts_list', { labels: true, engine: 'claude', start: 'wORK', by: 'tap' }, 30_000], ['accounts_list', { labels: true, engine: 'codex', start: 'Team 🦊', by: 'tap' }, 30_000],
    ])
  })

  it("an agent's is asked as the agent's, and one the person paused is refused with its line (#5904)", async () => {
    const paused = machine({ error: 'PAUSED', account: 'Work' })
    await expect(accountByLabel(paused, 'claude', 'Work', { ...at, by: 'agent' })).rejects.toMatchObject({ code: 'PAUSED', message: 'Work is paused. Choose another account: harness accounts' })
    expect(paused.asked).toEqual([['accounts_list', { labels: true, engine: 'claude', start: 'Work', by: 'agent' }, 30_000]])
  })

  it('is no folder for System default, when the machine says that it is that one', async () => {
    expect(await accountByLabel(machine({ labels: true, account: 'System default' }), 'claude', 'system default', at)).toEqual({})
  })

  it('asks nothing for an engine with no accounts, nor where none may be asked for', async () => {
    const any = machine({ labels: true, account: 'Work', claudeHome: WORK })
    for (const [engine, name] of [['opencode', 'OpenCode'], ['terminal', 'Terminal'], ['devin-cloud', 'devin-cloud']]) {
      await expect(accountByLabel(any, engine, 'Work', at)).rejects.toMatchObject({ code: 'NO_ACCOUNTS', message: `${name} does not run on an account Harness can switch.` })
    }
    await expect(accountByLabel(any, 'claude', 'Work', { ...at, not: 'NOT_YOURS' })).rejects.toMatchObject({ code: 'NOT_YOURS', message: 'Only Mac Studio\'s owner can choose its accounts. Leave the account out.' })
    await expect(accountByLabel(any, 'claude', 'Work', { ...at, not: 'UNSUPPORTED' })).rejects.toMatchObject({ code: 'UNSUPPORTED', message: UPDATE })
    expect(any.asked).toEqual([])
  })

  it.each<[string, Json]>([
    ['it knows no such request', { error: 'UNSUPPORTED' }],
    ['it refuses the request', { error: 'INVALID_REQUEST' }],
    ['a code every object has', { error: 'constructor' }],
    ['every account there is, as part 2 lists them', { engines: [{ engine: 'claude', accounts: [{ email: 'planted@example.invalid' }], newAgentsHome: WORK }] }],
    ['every account by its label, as one that knows no start', { labels: true, engines: [] }],
    ['another account', { labels: true, account: 'Spare', claudeHome: TEAM }],
    ['an account by what is no label', { labels: true, account: 'planted@example.invalid', claudeHome: WORK }],
    ['no folder', { labels: true, account: 'Work' }],
    ['a folder that is none', { labels: true, account: 'Work', claudeHome: '' }],
    ['the other engine\'s', { labels: true, account: 'Work', codexHome: TEAM }],
    ['a folder that doesn\'t say whose', { labels: true, claudeHome: WORK }],
    ['a refusal without its account', { error: 'SIGNED_OUT' }],
    ['nothing', {}],
  ])('that an older Harness can\'t name is to be updated, and is never another account: %s', async (_, answer) => {
    await expect(accountByLabel(machine(answer), 'claude', 'Work', at)).rejects.toMatchObject({ code: 'UNSUPPORTED', message: UPDATE })
  })

  it('a folder for System default is none of its answers', async () => {
    await expect(accountByLabel(machine({ labels: true, account: 'System default', claudeHome: WORK }), 'claude', 'System default', at)).rejects.toMatchObject({ code: 'UNSUPPORTED' })
  })

  it.each<[string, Json | (() => Promise<Json>), string]>([
    ['nobody can say who is signed in', { error: 'BUSY', account: 'Work' }, 'BUSY'],
    ['its sign-in can\'t be read just now', { error: 'NOT_READY', account: 'Work' }, 'NOT_READY'],
    ['the service is down', { error: 'SERVICE_UNAVAILABLE' }, 'SERVICE_UNAVAILABLE'],
    ['the service failed', { error: 'SERVICE_FAILED', detail: WORK }, 'SERVICE_FAILED'],
    ['accounts it can\'t read', { error: 'INTERNAL' }, 'INTERNAL'],
    ['no answer in time', async () => { throw new AgentClientError('TIMEOUT', `no answer about ${WORK}`) }, 'SERVICE_UNAVAILABLE'],
  ])('that could not be read is asked for again, and nothing is taken in its place: %s', async (_, answer, code) => {
    await expect(accountByLabel(machine(answer), 'claude', 'Work', at)).rejects.toMatchObject({ code, message: UNREAD })
  })

  it('a line that went says so itself', async () => {
    await expect(accountByLabel(machine(async () => { throw new Error('The connection closed.') }), 'claude', 'Work', at)).rejects.toThrow(new Error('The connection closed.'))
  })

  it('is asked for again while its service starts, and for no other answer', async () => {
    const time = clock(), starting = inTurn(DOWN, DOWN, { labels: true, account: 'Work', claudeHome: WORK })
    expect(await accountByLabel(starting, 'claude', 'Work', { ...at, ...time })).toEqual({ claudeHome: WORK })
    expect([time.waits, starting.asked.map(([, , ms]) => ms)]).toEqual([[1_000, 3_000], [30_000, 29_000, 26_000]])
    const changed = inTurn(LINE, { labels: true, account: 'Work', claudeHome: WORK })
    expect(await accountByLabel(changed, 'claude', 'Work', { ...at, ...clock() })).toEqual({ claudeHome: WORK })
    for (const error of ['BUSY', 'NO_ROOM', 'INTERNAL']) {
      const one = machine({ error, account: 'Work' }), still = clock()
      await expect(accountByLabel(one, 'claude', 'Work', { ...at, ...still })).rejects.toThrow()
      expect([one.asked.length, still.waits]).toEqual([1, []])
    }
    const slow = clock(), each = machine(async () => { slow.takes(30_000); return DOWN })
    await expect(accountByLabel(each, 'claude', 'Work', { ...at, ...slow })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    expect([each.asked.length, slow.waits]).toEqual([1, []])
  })
})
