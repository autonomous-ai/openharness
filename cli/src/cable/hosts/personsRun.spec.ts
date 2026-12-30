// Whether a person started an agent's run, by its command line and its parents (personsRun.ts). Every path and word is made up.
import { describe, expect, it } from 'vitest'
import type { ProcessEngine } from '../../engines/types.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { isPersonsRun } from './personsRun.js'

/** From the process asked for up to the first, each by its command line. */
function run(engine: ProcessEngine, ...lines: string[]): boolean | undefined {
  const rows = lines.map((args, n): RunningProcess => ({ pid: 100 - n, ppid: 99 - n, executable: args.split(' ')[0], args }))
  return isPersonsRun(engine, 100, new Map(rows.map((row) => [row.pid, row])))
}
const SHELL = '-zsh', APP = '/Applications/iTerm.app/Contents/MacOS/iTerm2'

describe('its command line', () => {
  it.each<[ProcessEngine, string]>([
    ['pi', 'node /made/bin/pi --model up/one'],
    ['cursor', '/made/bin/cursor-agent --use-system-ca /made/cursor-agent/versions/1/index.js --model one'],
    ['muse', 'muse --model one'],
    ['copilot', 'copilot'],
    ['copilot', 'copilot --model one -i tidy'],
    ['devin', 'devin -r made-1'],
    ['opencode', 'opencode /made/run'],
    ['hermes', 'python /made/hermes-agent/hermes -p work chat -q tidy'],
    ['agy', 'agy --model one'],
  ])('%s with no flag of a script\'s: %s', (engine, line) => {
    expect(run(engine, line, SHELL, APP)).toBe(true)
  })

  it.each<[ProcessEngine, string]>([
    ['pi', 'node /made/bin/pi -p tidy'],
    ['pi', 'node /made/bin/pi --print tidy'],
    ['pi', 'node /made/bin/pi --mode rpc'],
    ['cursor', 'cursor-agent -p tidy'],
    ['cursor', 'cursor-agent -fp tidy'],
    ['cursor', 'cursor-agent --print tidy'],
    ['muse', 'muse exec tidy'],
    ['muse', 'muse --model one serve'],
    ['muse', 'muse acp'],
    ['copilot', 'node /made/bin/copilot -p tidy'],
    ['copilot', 'copilot --prompt=tidy'],
    ['copilot', 'copilot --acp'],
    ['devin', 'devin -p tidy'],
    ['devin', 'devin --print tidy'],
    ['devin', 'devin acp'],
    ['opencode', 'opencode run tidy'],
    ['opencode', 'opencode serve'],
    ['hermes', 'python /made/hermes-agent/hermes -z tidy'],
    ['hermes', 'hermes --oneshot tidy'],
    ['hermes', 'hermes chat -Q -q tidy'],
    ['hermes', 'hermes acp'],
    ['agy', 'agy -p tidy'],
    ['agy', 'agy --prompt tidy'],
    // An odd quote in its words hides none of its flags.
    ['pi', 'node /made/bin/pi it\'s --print that\'s'],
  ])('%s with one: %s', (engine, line) => {
    expect(run(engine, line, SHELL, APP)).toBe(false)
  })

  it('one that can\'t be read: empty, another account\'s, the name a program gave itself, another program\'s', () => {
    const row: RunningProcess = { pid: 100, ppid: 1, executable: 'copilot', args: 'copilot' }
    const isPersons = (over: Partial<RunningProcess>): boolean | undefined => isPersonsRun('copilot', 100, new Map([[100, { ...row, ...over }]]))
    expect([isPersons({}), isPersons({ args: ' ' }), isPersons({ other: true })]).toEqual([true, false, false])
    expect(run('pi', 'pi', SHELL)).toBe(false)
    expect(run('openclaw', 'openclaw', SHELL)).toBe(false)
    expect(run('muse', '-zsh', APP)).toBe(false)
  })

  it('one not on the list is not known yet', () => {
    expect(isPersonsRun('pi', 7, new Map())).toBeUndefined()
  })

  it('an engine that marks a script\'s run itself is not asked about', () => {
    expect(isPersonsRun('claude', 7, new Map())).toBe(true)
  })
})

describe('who started it', () => {
  const PI = 'node /made/bin/pi'

  it('another agent, by any number of shells: not a person', () => {
    expect(run('pi', PI, 'claude', SHELL, APP)).toBe(false)
    expect(run('pi', PI, '/bin/zsh -c tidy', 'sh -c tidy', 'codex', SHELL)).toBe(false)
  })

  it('one of its own kind from its shell tool too', () => {
    expect(run('pi', PI, '/bin/bash -c tidy', 'pi', SHELL)).toBe(false)
  })

  it('its own launcher is no other agent', () => {
    expect(run('copilot', '/made/copilot/bin/copilot', 'node /made/bin/copilot', SHELL, APP)).toBe(true)
  })
})
