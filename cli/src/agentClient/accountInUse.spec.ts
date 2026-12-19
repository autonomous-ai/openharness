import { describe, expect, it } from 'vitest'
import { accountInUse } from './accountInUse.js'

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

describe('the account in use', () => {
  it('is its engine\'s, in the field agent_create takes, asked once and for 2 s at most', async () => {
    const both = machine(engines({ newAgentsHome: WORK }, { newAgentsHome: TEAM }))
    expect(await accountInUse(both, 'claude')).toEqual({ claudeHome: WORK })
    expect(await accountInUse(both, 'codex')).toEqual({ codexHome: TEAM })
    expect(both.asked).toEqual([['accounts_list', { newAgents: true }, 2_000], ['accounts_list', { newAgents: true }, 2_000]])
  })

  it('is no folder for System default', async () => {
    const codexPicked = machine(engines({ newAgentsHome: null }, { newAgentsHome: TEAM }))
    expect(await accountInUse(codexPicked, 'claude')).toEqual({})
  })

  it('asks nothing for an engine with no accounts', async () => {
    const any = machine(engines({ newAgentsHome: WORK }))
    for (const engine of ['opencode', 'openclaw', 'terminal', 'devin-cloud', 'toString']) expect(await accountInUse(any, engine)).toEqual({})
    expect(any.asked).toEqual([])
  })

  it.each<[string, Json | (() => Promise<Json>)]>([
    ['an older Harness', { error: 'UNSUPPORTED' }],
    ['a service that is down', { error: 'SERVICE_UNAVAILABLE' }],
    ['accounts it can\'t read', { error: 'INTERNAL' }],
    ['no answer in time', async () => { throw new Error(`no answer about ${WORK}`) }],
    ['another engine\'s alone', { engines: [{ engine: 'codex', newAgents: 'x1', newAgentsHome: TEAM }] }],
    ['an answer of another shape', { engines: 'none' }],
    ['rows of another shape', { engines: [null, 'claude', { engine: 'claude', newAgentsHome: 7 }] }],
  ])('is none with %s: the start goes on as today', async (_, answer) => {
    expect(await accountInUse(machine(answer), 'claude')).toEqual({})
  })

  it.each<[string, Json, string]>([
    ['by its name', { name: 'Work', number: 1 }, 'Work'],
    ['by its number, with no name', { name: null, number: 2 }, 'Account 2'],
    ['by its number, never a name that holds an email', { name: 'Mine (ada@example.invalid)', number: 3 }, 'Account 3'],
    ['by its number, never a name a terminal would act on', { name: '\u001b[2J', number: 4 }, 'Account 4'],
  ])('whose folder is gone holds the start, %s', async (_, said, label) => {
    await expect(accountInUse(machine(engines({ missing: true, ...said })), 'claude')).rejects.toThrow(new Error(`${label}'s folder is gone. Choose another account.`))
    // The other engine's account is there.
    expect(await accountInUse(machine(engines({ missing: true, ...said }, { newAgentsHome: TEAM })), 'codex')).toEqual({ codexHome: TEAM })
  })
})
