import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { machineChoices, newAgentPayload, newCommand, NewUsageError, parseNewArgs, resolveNewMachine, trustAsked, type NewCommandDeps, type NewSocket } from './newCommand.js'
import { SANDBOXED } from './unreachable.js'
import { AgentClientError } from '../agentClient/daemon.js'
import type { DeskDoor, DeskTab } from '../agentClient/deskTab.js'
import type { LedgerMember } from '../agentClient/ledger.js'
import type { StartWord } from '../messages/startLog.js'

/** The computer's clock: UTC, 12-hour. */
vi.mock('../cable/dialClock.js', async (original) => ({
  ...await original<typeof import('../cable/dialClock.js')>(), hour24: () => false, localOffsetMin: () => 0,
}))

// POSIX paths, read by POSIX rules wherever the spec runs: on Windows the shell's paths are read as Windows ones.
const env = { cwd: '/work/repo', home: '/home/me', platform: 'linux' as const }

describe('harness new: the words', () => {
  it('takes a folder, --local and a token file on this computer only, on Windows', () => {
    const windows = { cwd: 'C:\\work', home: 'C:\\Users\\u', platform: 'win32' as const, isFolder: () => true }
    expect(() => parseNewArgs(['claude', '\\\\host\\share\\repo'], windows))
      .toThrow(new NewUsageError('The folder must be on this computer: map a network folder to a drive letter.'))
    expect(() => parseNewArgs(['openclaw', '--local', '\\\\host\\s'], windows)).toThrow(new NewUsageError('--local must be a full path on this computer.'))
    expect(() => parseNewArgs(['claude', '--program-token-file', '//host/s/t'], windows))
      .toThrow(new NewUsageError('--program-token-file must be a full path on this computer.'))
    expect(parseNewArgs(['claude', 'Z:\\repo'], windows)).toMatchObject({ cwd: 'Z:\\repo' })
    // Where each resolves: typed in a folder on another computer, `.` or a relative path is on it too.
    const onShare = { ...windows, cwd: '\\\\host\\share\\work' }
    expect(() => parseNewArgs(['claude'], onShare)).toThrow('map a network folder to a drive letter')
    expect(() => parseNewArgs(['claude', '.\\api'], onShare)).toThrow('map a network folder to a drive letter')
    expect(() => parseNewArgs(['claude', 'C:\\repo', '--program-token-file', 't'], onShare)).toThrow('--program-token-file must be a full path on this computer.')
    expect(parseNewArgs(['claude', '--machine', 'mini', '~\\api'], onShare)).toMatchObject({ cwd: '~/api' })
  })

  it('asks nothing: claude, here, on this machine', () => {
    expect(parseNewArgs([], env)).toEqual({
      agent: 'claude', machine: null, cwd: '/work/repo', projectName: null, mode: null, prompt: null, name: null, repo: null, acuLimit: null, model: null, tab: null, local: null, programTokenFile: null, json: false,
    })
  })

  it('sends a model as the app\'s box does, for the machine to check, and none for a terminal', () => {
    const args = parseNewArgs(['claude', '--model', 'haiku', 'snake', '--', 'build', 'it'], env)
    expect(args).toMatchObject({ agent: 'claude', model: 'haiku', projectName: 'snake', prompt: 'build it' })
    expect(newAgentPayload(args, null)).toMatchObject({ engine: 'claude', model: 'haiku', projectSource: 'new', projectName: 'snake' })
    const chosen = parseNewArgs(['codex', '--model', 'qwen/qwen4-35b-a3b', '--', 'check'], env)
    expect(newAgentPayload(chosen, '/work/repo')).toMatchObject({ engine: 'codex', model: 'qwen/qwen4-35b-a3b' })
    expect(newAgentPayload(parseNewArgs(['claude'], env), '/work/repo')).not.toHaveProperty('model')
    expect(() => parseNewArgs(['claude', '--model'], env)).toThrow('--model needs a value.')
    expect(() => parseNewArgs(['terminal', '--model', 'haiku'], env)).toThrow('A terminal runs no model')
  })

  it('reads agent, --machine and a folder in any order', () => {
    const typed = parseNewArgs(['codex', '--machine', 'mini', '~/code/auth'], env)
    expect(typed).toMatchObject({ agent: 'codex', machine: 'mini', cwd: '~/code/auth', projectName: null })
    expect(parseNewArgs(['~/code/auth', '--machine', 'mini', 'codex'], env)).toEqual(typed)
    expect(parseNewArgs(['codex', '--machine', 'Mac mini'], env)).toMatchObject({ machine: 'Mac mini' })
    // On this machine ~ and relative paths are resolved here, from where it was run.
    expect(parseNewArgs(['codex', '~/code/auth'], env).cwd).toBe('/home/me/code/auth')
    expect(parseNewArgs(['codex', './api'], env).cwd).toBe('/work/repo/api')
    expect(parseNewArgs(['.'], env)).toMatchObject({ agent: 'claude', cwd: '/work/repo' })
  })

  it('takes a second word, or --new, as a new project', () => {
    expect(parseNewArgs(['codex', 'my-game'], env)).toMatchObject({ agent: 'codex', cwd: null, projectName: 'my-game' })
    expect(parseNewArgs(['codex', '--new'], env)).toMatchObject({ cwd: null, projectName: '' })
    expect(parseNewArgs(['--new', 'my game', 'codex'], env)).toMatchObject({ agent: 'codex', projectName: 'my game' })
    // Another machine has no "here": with nothing named it is a new project there.
    expect(parseNewArgs(['codex', '--machine', 'mini'], env)).toMatchObject({ machine: 'mini', cwd: null, projectName: '' })
  })

  it('refuses the old @machine, saying what to type, rather than making a project called "@office" here', () => {
    // `harness new claude @office lamp-first-task` named office until 2026-10-14; read as a word now, it would be this
    // machine and a project of that name.
    expect(() => parseNewArgs(['claude', '@office', 'lamp-first-task'], env)).toThrow(new NewUsageError('Name the machine with --machine office.'))
    expect(() => parseNewArgs(['claude', '@Mac mini'], env)).toThrow(new NewUsageError('Name the machine with --machine "Mac mini".'))
    expect(() => parseNewArgs(['@'], env)).toThrow(new NewUsageError('Name the machine with --machine <name>.'))
    expect(() => parseNewArgs(['codex', '--new', '@office'], env)).toThrow(new NewUsageError('Name the machine with --machine office.'))
  })

  it('takes the task after --, or as --task, with nothing to quote', () => {
    expect(parseNewArgs(['codex', '--', 'fix', 'the', 'flaky', 'login', 'test'], env)).toMatchObject({ agent: 'codex', prompt: 'fix the flaky login test', cwd: '/work/repo' })
    expect(parseNewArgs(['--task', 'write the README'], env).prompt).toBe('write the README')
    // Words after -- are never read as an agent, a machine or a folder.
    expect(parseNewArgs(['--', '@mini', '--machine', '~/x'], env)).toMatchObject({ agent: 'claude', machine: null, prompt: '@mini --machine ~/x' })
  })

  it('reads a path the shell already expanded as the other machine\'s home', () => {
    // `harness new codex --machine mini ~/code/auth`, unquoted: zsh hands over /home/me/code/auth.
    expect(parseNewArgs(['codex', '--machine', 'mini', '/home/me/code/auth'], env).cwd).toBe('~/code/auth')
    expect(parseNewArgs(['codex', '--machine', 'mini', '/home/me'], env).cwd).toBe('~')
    expect(parseNewArgs(['codex', '--machine', 'mini', '/srv/app'], env).cwd).toBe('/srv/app')
    // On this machine an absolute path is just that.
    expect(parseNewArgs(['codex', '/home/me/code/auth'], env).cwd).toBe('/home/me/code/auth')
  })

  it('reads the paths a Windows shell hands over as folders, not as a project name', () => {
    const windows = { cwd: 'C:\\work\\repo', home: 'C:\\Users\\me', platform: 'win32' as const }
    // The install job's check (B5.12): `harness new terminal $env:TEMP\harness-check-proj --json`.
    expect(parseNewArgs(['terminal', 'C:\\Users\\me\\AppData\\Local\\Temp\\harness-check-proj', '--json'], windows))
      .toMatchObject({ agent: 'terminal', cwd: 'C:\\Users\\me\\AppData\\Local\\Temp\\harness-check-proj', projectName: null })
    expect(parseNewArgs(['codex', 'C:/code/api'], windows)).toMatchObject({ cwd: 'C:/code/api', projectName: null })
    // A share is taken from a drive letter it is mapped to (#5070).
    expect(() => parseNewArgs(['codex', '\\\\server\\share\\api'], windows)).toThrow('map a network folder to a drive letter')
    expect(parseNewArgs(['codex', '.\\api'], windows).cwd).toBe('C:\\work\\repo\\api')
    expect(parseNewArgs(['codex', '..\\other'], windows).cwd).toBe('C:\\work\\other')
    expect(parseNewArgs(['codex', '~\\code\\auth'], windows).cwd).toBe('C:\\Users\\me\\code\\auth')
    // `--new` never takes a path as the new project's name.
    expect(() => parseNewArgs(['--new', 'C:\\x', 'codex'], windows)).toThrow(/not both/)
    // Another machine resolves its own home, and may not be Windows.
    expect(parseNewArgs(['codex', '--machine', 'mini', '~\\code\\auth'], windows).cwd).toBe('~/code/auth')
    expect(parseNewArgs(['codex', '--machine', 'mini', 'C:\\Users\\me\\code\\auth'], windows).cwd).toBe('~/code/auth')
    // A plain second word is still a new project, and off Windows a drive path is a name as before.
    expect(parseNewArgs(['codex', 'my-game'], windows)).toMatchObject({ cwd: null, projectName: 'my-game' })
    expect(parseNewArgs(['codex', 'C:\\x'], { ...env, platform: 'darwin' })).toMatchObject({ cwd: null, projectName: 'C:\\x' })
  })

  it('says what is wrong instead of guessing', () => {
    for (const argv of [['a', 'b', 'c'], ['--machine'], ['--machine', '--json'], ['--machine', ' '], ['--machine', 'a', '--machine', 'b'], ['/x', '/y'], ['codex', 'game', '/x'], ['--mode', 'yolo'], ['--prompt'], ['--wat'], ['-x'], ['codex', '..'], ['codex', '--machine', 'mini', './rel']]) {
      // `codex ..` is a folder, not an error; every other row must throw.
      if (argv.join(' ') === 'codex ..') { expect(parseNewArgs(argv, env).cwd).toBe('/work'); continue }
      expect(() => parseNewArgs(argv, env), argv.join(' ')).toThrow(NewUsageError)
    }
    expect(() => parseNewArgs(['codex', '!!!'], env)).toThrow(/no usable folder name/)
  })

  it('will not take a project for a terminal, which opens in a folder and makes none', () => {
    // The name used to be dropped: the terminal opened in the home folder and no project was made.
    expect(() => parseNewArgs(['terminal', 'my-game'], env)).toThrow(/does not make a project/)
    expect(() => parseNewArgs(['terminal', '--new'], env)).toThrow(NewUsageError)
    // Here, in a folder, or on another machine (its home): as before.
    expect(parseNewArgs(['terminal'], env)).toMatchObject({ agent: 'terminal', cwd: env.cwd, projectName: null })
    expect(parseNewArgs(['terminal', '~/code'], env)).toMatchObject({ cwd: `${env.home}/code`, projectName: null })
    expect(parseNewArgs(['terminal', '--machine', 'mini'], env)).toMatchObject({ machine: 'mini', cwd: null, projectName: '' })
    expect(newAgentPayload(parseNewArgs(['terminal', '--machine', 'mini'], env), null)).not.toHaveProperty('projectSource')
  })

  it('sends what the app sends', () => {
    const here = newAgentPayload(parseNewArgs(['codex', '--plan', '--prompt', 'fix the tests'], env), '/work/repo')
    expect(here).toMatchObject({ engine: 'codex', cwd: '/work/repo', permissionMode: 'plan', bypassPermission: false, prompt: 'fix the tests' })
    expect(here).not.toHaveProperty('projectSource')
    expect(typeof here.creationId).toBe('string')
    const fresh = newAgentPayload(parseNewArgs(['claude', 'My Game'], env), null)
    expect(fresh).toMatchObject({ engine: 'claude', projectSource: 'new', projectName: 'My-Game', bypassPermission: false })
    expect(fresh).not.toHaveProperty('permissionMode')
    expect(fresh).not.toHaveProperty('cwd')
    expect(newAgentPayload(parseNewArgs(['acme/blender', '.'], env), '/work/repo', 'codex')).toMatchObject({ engine: 'codex', dsh: 'acme/blender' })
  })

  it('sends a cloud coding agent its repository and ACU limit, and refuses them for any other agent (#1444)', () => {
    const args = parseNewArgs(['devin-cloud', '--machine', 'office', '--repo', 'acme/api', '--acu-limit', '10', '--json', '--', 'reply', 'to', 'the', 'thread'], env)
    expect(args).toMatchObject({ agent: 'devin-cloud', repo: 'acme/api', acuLimit: 10, prompt: 'reply to the thread' })
    expect(newAgentPayload(args, null)).toMatchObject({ engine: 'devin-cloud', repositoryUrl: 'acme/api', acuLimit: 10, prompt: 'reply to the thread' })
    expect(newAgentPayload(parseNewArgs(['devin-cloud', '--', 'x'], env), null)).not.toHaveProperty('repositoryUrl')
    expect(() => parseNewArgs(['codex', '--repo', 'acme/api'], env)).toThrow(/--repo is for a cloud agent/)
    expect(() => parseNewArgs(['devin-cloud', '--repo', ' ', '--', 'x'], env)).toThrow(/--repo needs a value/)
    expect(() => parseNewArgs(['devin-cloud', '--acu-limit', '0'], env)).toThrow(/1 to 1000/)
    expect(() => parseNewArgs(['devin-cloud', '--acu-limit', '2.5'], env)).toThrow(/1 to 1000/)
  })

  // Task #4215: an agent starts with its owner's own settings. A mode is sent only when the person typed one;
  // the default `auto` went to every engine that has it, and before that to every engine, which the daemon refused
  // (INVALID_PERMISSION_MODE) for the ten without a PERMISSION_MODES row.
  it('sends a permission mode only when the person typed one', () => {
    for (const agent of ['claude', 'codex', 'opencode', 'hermes', 'pi', 'amp', 'muse', 'kilo', 'grok', 'devin', 'commandcode', 'agy', 'copilot']) {
      const payload = newAgentPayload(parseNewArgs([agent], env), '/work/repo')
      expect(payload, agent).toMatchObject({ engine: agent, bypassPermission: false })
      expect(payload, agent).not.toHaveProperty('permissionMode')
    }
    expect(newAgentPayload(parseNewArgs(['acme/blender'], env), '/work/repo', 'claude')).not.toHaveProperty('permissionMode')
    expect(newAgentPayload(parseNewArgs(['claude', '--mode', 'auto'], env), '/work/repo')).toMatchObject({ permissionMode: 'auto', bypassPermission: true })
    expect(newAgentPayload(parseNewArgs(['codex', '--mode', 'full'], env), '/work/repo')).toMatchObject({ permissionMode: 'full', bypassPermission: true })
    expect(newAgentPayload(parseNewArgs(['claude', '--plan'], env), '/work/repo')).toMatchObject({ permissionMode: 'plan', bypassPermission: false })
    expect(newAgentPayload(parseNewArgs(['terminal', '--mode', 'auto'], env), '/work/repo')).not.toHaveProperty('permissionMode')
    // A mode the person typed stays theirs to get wrong: the daemon refuses it, it is not silently swapped.
    expect(newAgentPayload(parseNewArgs(['hermes', '--mode', 'ask'], env), '/work/repo')).toMatchObject({ engine: 'hermes', permissionMode: 'ask', bypassPermission: false })
    expect(newAgentPayload(parseNewArgs(['hermes', '--plan'], env), '/work/repo')).toMatchObject({ engine: 'hermes', permissionMode: 'plan', bypassPermission: false })
    expect(newAgentPayload(parseNewArgs(['hermes', '--mode', 'auto'], env), '/work/repo')).toMatchObject({ engine: 'hermes', permissionMode: 'auto', bypassPermission: false })
  })

  it('finds the machine by id, name or an unambiguous start of one', () => {
    const machines = [
      { machineId: 'm1', label: 'Mac mini', status: 'online', current: false },
      { machineId: 'm2', label: 'MacBook Pro', status: 'online', current: true },
    ]
    expect(resolveNewMachine('m1', machines).label).toBe('Mac mini')
    expect(resolveNewMachine('mac mini', machines).machineId).toBe('m1')
    expect(resolveNewMachine('macb', machines).machineId).toBe('m2')
    expect(() => resolveNewMachine('mac', machines)).toThrow(/could be Mac mini or MacBook Pro/)
    expect(() => resolveNewMachine('linux', machines)).toThrow(/No machine called/)
  })

  // Seen 2026-10-16: `harness ps --machine "Mac Auto"` said `No machine called “Mac Auto”` for a machine Tuan
  // shared with this account, which the app opened and created on with the owner's rights.
  it('finds a machine shared with the account, and its own machine wins a name both have', () => {
    const machines = machineChoices({
      machines: [
        { machineId: 'own', name: 'MacBook Pro', hostname: 'mbp.local', status: 'running' },
        { machineId: 'own-mini', name: ' ', hostname: 'Mac mini', status: '' },
      ],
      sharedMachines: [
        { machineId: 'auto', name: 'Mac Auto', status: 'running', share: { ownerName: 'Tuan', added: true } },
        { machineId: 'theirs-mini', name: 'Mac mini', status: 'running', share: { ownerName: 'Dee', added: true } },
        { machineId: 'team', name: 'gpu-box', status: 'running', share: { ownerName: 'Lee', added: false } },
        { machineId: 'nameless', hostname: 'studio.local', share: { ownerName: '  ', added: true } },
      ],
    }, 'own')
    expect(machines.map((machine) => [machine.machineId, machine.label, machine.status, machine.current, machine.sharedBy, machine.toAdd])).toEqual([
      ['own', 'MacBook Pro', 'running', true, undefined, undefined],
      ['own-mini', 'Mac mini', 'unknown', false, undefined, undefined],
      ['auto', 'Mac Auto', 'running', false, 'Tuan', undefined],
      ['theirs-mini', 'Mac mini', 'running', false, 'Dee', undefined],
      ['team', 'gpu-box', 'running', false, 'Lee', true],
      ['nameless', 'studio.local', 'unknown', false, 'another account', undefined],
    ])
    expect(resolveNewMachine('Mac Auto', machines).machineId).toBe('auto')
    expect(resolveNewMachine('auto', machines).machineId).toBe('auto')
    expect(resolveNewMachine('mac mini', machines).machineId).toBe('own-mini')
    // A domain share not added yet is not the account's to use: its machine refuses it. Named, it says how to add it.
    expect(() => resolveNewMachine('gpu-box', machines)).toThrow('Lee shared “gpu-box” with everyone at your company. Add it first: Machines › Shared with your team, in the app or hn.')
    expect(() => resolveNewMachine('team', machines)).toThrow(/Add it first/)
    expect(() => resolveNewMachine('gpu', machines)).toThrow('No machine called “gpu”. Yours: MacBook Pro, Mac mini. Shared with you: Mac Auto, Mac mini, studio.local.')
    expect(() => resolveNewMachine('linux', machineChoices({}, null))).toThrow('No machine called “linux”. Yours: none.')
  })

  // A skill run's OpenClaw keeps its runtime and tools in the pane's own process, on a folder of its own (#4173).
  const at = { cwd: '/work', home: '/home/u', platform: 'linux' as const, isFolder: (p: string) => ['/run/skill-1', '/work/run it', "/run/it's"].includes(p) }
  const ARGS = parseNewArgs([], env)
  it('--local names the folder an OpenClaw run lives in', () => {
    expect(parseNewArgs(['openclaw', '--local', '/run/skill-1', '--', 'do it'], at)).toMatchObject({ agent: 'openclaw', local: '/run/skill-1', prompt: 'do it', cwd: '/work' })
    expect(parseNewArgs(['openclaw', '--local', 'run it'], at).local).toBe('/work/run it')
    expect(parseNewArgs(['openclaw', '--local', '/run/skill-1/'], at).local).toBe('/run/skill-1')
    expect(parseNewArgs(['openclaw', '--local', "/run/it's"], at).local).toBe("/run/it's")
    expect(parseNewArgs(['openclaw'], at).local).toBeNull()
  })

  it('--local is refused for another agent, another machine, a folder that is not there, and with no value', () => {
    expect(() => parseNewArgs(['codex', '--local', '/run/skill-1'], at)).toThrow('--local is for OpenClaw only.')
    expect(() => parseNewArgs(['--local', '/run/skill-1'], at)).toThrow('--local is for OpenClaw only.')
    expect(() => parseNewArgs(['openclaw', '--machine', 'office', '--local', '/run/skill-1'], at)).toThrow('--local runs on this computer only.')
    expect(() => parseNewArgs(['openclaw', '--local', '/nowhere'], at)).toThrow('/nowhere is not a folder.')
    expect(() => parseNewArgs(['openclaw', '--local', '--json'], at)).toThrow('--local needs a value.')
  })

  it('the folder goes with the create, and only then', () => {
    expect(newAgentPayload({ ...ARGS, agent: 'openclaw', local: '/run/skill-1' }, '/work')).toMatchObject({ engine: 'openclaw', openclawLocal: '/run/skill-1' })
    expect(newAgentPayload({ ...ARGS, agent: 'openclaw', local: null }, '/work')).not.toHaveProperty('openclawLocal')
  })
})

class FakeSocket extends EventEmitter implements NewSocket {
  sent: Array<{ type: string; payload: Record<string, unknown> }> = []
  constructor(
    private answer: (frame: { type: string; payload: Record<string, unknown> }) => Record<string, unknown> | null,
    private connected: Record<string, unknown> = {},
  ) {
    super()
  }
  // Opens once somebody is listening for it, as a real socket opens after it is constructed.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  override on(event: string, listener: (...args: any[]) => void): this {
    super.on(event, listener)
    if (event === 'open') queueMicrotask(() => this.emit('open'))
    return this
  }
  send(data: string): void {
    const frame = JSON.parse(data) as { type: string; payload: Record<string, unknown> }
    this.sent.push(frame)
    queueMicrotask(() => {
      if (frame.type === 'machine_select') { this.emit('message', JSON.stringify({ type: 'connected', payload: this.connected })); return }
      const payload = this.answer(frame)
      if (payload) this.emit('message', JSON.stringify({ type: `${frame.type}_result`, payload: { ...payload, requestId: frame.payload.requestId } }))
    })
  }
  close(): void {}
}

/** The account's desk as `harness new` reaches it, and what was asked of it: unreadable unless it is given [tabs]. */
function door(tabs: DeskTab[] | null = null, over: { shared?: string[]; filled?: boolean; steps?: string[] } = {}) {
  const adds: Array<[string, LedgerMember]> = [], words: StartWord[] = []
  let reads = 0
  const fake: DeskDoor = {
    tabs: async () => { reads++; return tabs },
    add: async (puts) => {
      over.steps?.push('add')
      for (const { tabId, pane } of puts) adds.push([tabId, pane])
      return tabs?.map((each) => ({ ...each, panes: [...each.panes, ...over.filled ? [] : puts.filter((put) => put.tabId === each.id).map((put) => put.pane)] })) ?? null
    },
    shared: async () => new Set(over.shared),
    log: async (word) => { words.push(word) },
  }
  return { ...fake, adds, words, read: () => reads }
}

function deps(argv: string[], socket: FakeSocket, over: Partial<NewCommandDeps> = {}): NewCommandDeps & { out: string[]; err: string[] } {
  const out: string[] = []
  const err: string[] = []
  return {
    argv, cwd: env.cwd, home: env.home, port: 1, localMachineId: 'm2',
    daemonRunning: () => true,
    listMachines: async () => [
      { machineId: 'm1', label: 'Mac mini', status: 'online', current: false },
      { machineId: 'm2', label: 'MacBook Pro', status: 'online', current: true },
    ],
    connect: () => socket,
    output: (line) => out.push(line), error: (line) => err.push(line),
    // Never the engines' settings of whoever runs the tests.
    env: { HOME: '/nonexistent/home', CODEX_HOME: '/nonexistent/codex' },
    // Never the account's own desk.
    desk: () => door(),
    // No spec waits for real between two asks.
    sleep: async () => {},
    timeoutMs: 200, out, err, ...over,
  }
}

/** A connect that fails with [code], as `ws` reports it: one 'error', then 'close'. */
class RefusedSocket extends EventEmitter implements NewSocket {
  constructor(private code: string) { super() }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  override on(event: string, listener: (...args: any[]) => void): this {
    super.on(event, listener)
    if (event === 'error') queueMicrotask(() => {
      this.emit('error', Object.assign(new Error(`connect ${this.code} 127.0.0.1:1`), { code: this.code }))
      this.emit('close', 1006, '')
    })
    return this
  }
  send(): void {}
  close(): void {}
}

describe('harness new: the daemon', () => {
  const ME = 'm2'
  // A real folder: `harness new` itself asks the disk whether it is one.
  const FOLDER = mkdtempSync(join(tmpdir(), 'harness-local-'))
  async function newWith(argv: string[], over: { connected: Record<string, unknown> }) {
    const socket = new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'created', agent: { id: 'a1', name: 'skill-1' } } : null, over.connected)
    const d = deps(argv, socket)
    const code = await newCommand(d)
    return { code, errors: d.err, sent: socket.sent }
  }

  it('refuses --local against a daemon that does not say it knows it, before anything is sent', async () => {
    const run = await newWith(['openclaw', '--local', FOLDER], { connected: { machineId: ME } })
    expect(run.code).toBe(1)
    expect(run.errors).toEqual(['This Harness daemon is too old for --local. Restart Harness.'])
    expect(run.sent.filter((frame) => frame.type !== 'machine_select')).toEqual([])
  })

  it('sends --local to a daemon that knows it', async () => {
    const run = await newWith(['openclaw', '--local', FOLDER], { connected: { machineId: ME, features: ['openclaw-local'] } })
    expect(run.sent.find((frame) => frame.type === 'agent_create')!.payload).toMatchObject({ engine: 'openclaw', openclawLocal: FOLDER })
  })

  it('says a sandbox is in the way when the daemon runs but its port is refused, and passes on anything else', async () => {
    // Linux: the signal reaches the daemon, so it runs, and the sandbox refuses the connect (lib/unreachable.ts).
    const sandboxed = deps(['claude', '--name', 'opinion', '--', 'a second opinion'], new FakeSocket(() => null), { connect: () => new RefusedSocket('EPERM') })
    expect(await newCommand(sandboxed)).toBe(1)
    expect(sandboxed.err).toEqual([SANDBOXED])
    const json = deps(['claude', '--json'], new FakeSocket(() => null), { connect: () => new RefusedSocket('EACCES') })
    expect(await newCommand(json)).toBe(1)
    expect(JSON.parse(json.out[0]!)).toEqual({ ok: false, error: SANDBOXED })
    // Nothing listening is not a sandbox's doing: said as the connection said it.
    const refused = deps(['claude'], new FakeSocket(() => null), { connect: () => new RefusedSocket('ECONNREFUSED') })
    expect(await newCommand(refused)).toBe(1)
    expect(refused.err).toEqual(['connect ECONNREFUSED 127.0.0.1:1'])
  })

  it('selects this machine, creates here and says where', async () => {
    const socket = new FakeSocket((frame) => frame.type === 'agent_create'
      ? { state: 'created', agent: { id: 'a1', name: 'Codex harness 9-19 10:02', cwd: '/work/repo' } } : null)
    const d = deps(['codex'], socket)
    expect(await newCommand(d)).toBe(0)
    expect(socket.sent.map((frame) => frame.type)).toEqual(['machine_select', 'agent_create'])
    // A tool, not a window: a window would turn the question watcher on and count as someone looking.
    expect(socket.sent[0]!.payload).toEqual({ machineId: 'm2', localProtocolVersion: 1, tool: true })
    expect(socket.sent[1]!.payload).toMatchObject({ engine: 'codex', cwd: '/work/repo' })
    expect(d.out[0]).toBe('Created Codex harness 9-19 10:02 on this computer in /work/repo.')
  })

  it('asks another machine where its home is before using ~', async () => {
    const socket = new FakeSocket((frame) => frame.type === 'fs_list_dir' ? { path: '/Users/mini', entries: [] }
      : frame.type === 'agent_create' ? { state: 'created', agent: { id: 'a2', name: 'auth' } } : null)
    const d = deps(['codex', '--machine', 'mini', '~/code/auth', '--json'], socket)
    expect(await newCommand(d)).toBe(0)
    expect(socket.sent[0]!.payload.machineId).toBe('m1')
    expect(socket.sent.map((frame) => frame.type)).toEqual(['machine_select', 'fs_list_dir', 'accounts_list', 'agent_create'])
    expect(socket.sent[3]!.payload.cwd).toBe('/Users/mini/code/auth')
    expect(JSON.parse(d.out[0]!)).toMatchObject({ ok: true, machineId: 'm1', agent: { id: 'a2' } })
  })

  it('says a shared machine\'s label and the daemon\'s name and folder as they are: no bidi override, no zero-width mark (#6008)', async () => {
    const created = new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'created', agent: { id: 'a9b8c7d6e5', name: 'sp\u202Eare\u200B', project: { cwd: '/work/\u202Erepo' } } } : null)
    const d = deps(['claude', '--machine', 'm1', 'scratch'], created, { listMachines: async () => [
      { machineId: 'm1', label: 'Mac\u202E mini\u200B', status: 'online', current: false, sharedBy: 'Kim' }, { machineId: 'm2', label: 'MacBook Pro', status: 'online', current: true }] })
    await newCommand(d)
    expect(d.out[0]).toBe('Created spare on Mac mini in /work/repo.')
    for (const line of [...d.out, ...d.err]) expect(line).not.toMatch(/[\u200B\u202E]/)
    // A label of hidden marks alone is said by the machine's id's start; a line break in a name adds no line.
    const named = new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'created', agent: { id: 'a9b8c7d6e5', name: 'spare\nOpen it fake', project: { cwd: '/work/repo' } } } : null)
    const blank = deps(['claude', '--machine', 'm1', 'scratch'], named, { listMachines: async () => [
      { machineId: 'm1', label: '\u200B\u202E', status: 'online', current: false, sharedBy: 'Kim' }, { machineId: 'm2', label: 'MacBook Pro', status: 'online', current: true }] })
    await newCommand(blank)
    expect(blank.out[0]).toBe('Created spare Open it fake on m1 in /work/repo.')
  })

  it('tells a person or a program that started one on another machine how to read it and wait for it from here', async () => {
    // The lamp (lamp-4ace, 2026-10-14 21:36), a program outside Harness: `harness new claude @office lamp-first-task`
    // told it only ⌘O, and `show` and `wait` without the machine looked on the lamp alone.
    const created = (agent: Record<string, unknown>) => new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'created', agent } : null)
    const lamp = deps(['claude', '--machine', 'mini', 'lamp-first-task', '--', 'What is 2+2?'], created({ id: 'a9b8c7d6e5', name: 'lamp-first-task' }))
    expect(await newCommand(lamp)).toBe(0)
    expect(lamp.out).toEqual([
      'Created lamp-first-task on Mac mini.',
      'Open it in Tim with ⌘O.',
      'Read it: harness show --machine mini lamp-first-task · wait for it: harness wait --machine mini lamp-first-task',
    ])
    // A machine named with a space is quoted; a harness whose name is a sentence is called by its id.
    const spaced = deps(['claude', '--machine', 'Mac mini', 'scratch'], created({ id: 'a9b8c7d6e5', name: 'Claude harness 10-14 9:36' }))
    expect(await newCommand(spaced)).toBe(0)
    expect(spaced.out.at(-1)).toBe('Read it: harness show --machine "Mac mini" a9b8c7d6 · wait for it: harness wait --machine "Mac mini" a9b8c7d6')
    // This computer, named or not, is read without one, as before.
    const here = deps(['claude', '--machine', 'MacBook'], created({ id: 'h1', name: 'here' }))
    expect(await newCommand(here)).toBe(0)
    expect(here.out.at(-1)).toBe('Open it in Tim with ⌘O.')
  })

  // A typo used to reach the cloud service and come back a counted launch failure (Oct 26 report): refused here, in
  // the service's own words, before anything is sent.
  it.each([
    [['cursor-cloud'], 'Tell Cursor Cloud what to do.'],
    [['cursor-cloud', '--', '  '], 'Tell Cursor Cloud what to do.'],
    [['cursor-cloud', '--repo', 'gitlab.com/a/b', '--', 'x'], 'That is not a GitHub repository: give owner/name or https://github.com/owner/name.'],
    [['cursor-cloud', '--', 'x'], 'Choose a GitHub repository for Cursor Cloud.'],
    [['fo'], 'Tell Fo what to do.'],
  ])('refuses a cloud request the service would refuse, sending nothing: %j', async (argv, words) => {
    expect(() => parseNewArgs(argv, env)).toThrow(new NewUsageError(words))
    const socket = new FakeSocket(() => null)
    const refused = deps(argv, socket)
    expect(await newCommand(refused)).toBe(2)
    expect(refused.err[0]).toBe(words)
    expect(socket.sent).toEqual([])
  })

  it('lets Devin Cloud start without a repository, and a cloud agent with one', () => {
    expect(parseNewArgs(['devin-cloud', '--', 'x'], env)).toMatchObject({ agent: 'devin-cloud', prompt: 'x', repo: null })
    expect(parseNewArgs(['cursor-cloud', '--repo', 'https://github.com/acme/api', '--', 'x'], env)).toMatchObject({ repo: 'https://github.com/acme/api' })
    expect(parseNewArgs(['fo', '--task', 'book a table'], env)).toMatchObject({ agent: 'fo', prompt: 'book a table' })
  })

  it('refuses the old @machine before asking anything of a machine, and says what to type', async () => {
    const socket = new FakeSocket(() => null)
    const old = deps(['claude', '@office', 'lamp-first-task', '--', 'What is 2+2?'], socket)
    expect(await newCommand(old)).toBe(2)
    expect(old.err[0]).toBe('Name the machine with --machine office.')
    expect(socket.sent).toEqual([])
  })

  it('reads a store harness\'s engine off the machine, and will not create one that is not installed', async () => {
    const catalog = [{ id: 'acme/blender', engine: 'codex', installed: true }, { id: 'acme/typst', engine: 'claude', installed: false }]
    const socket = new FakeSocket((frame) => frame.type === 'dsh_list' ? { dsh: catalog }
      : frame.type === 'agent_create' ? { state: 'created', agent: { id: 'a3', name: 'Blender' } } : null)
    expect(await newCommand(deps(['acme/blender'], socket))).toBe(0)
    expect(socket.sent[2]!.payload).toMatchObject({ engine: 'codex', dsh: 'acme/blender' })
    const refused = deps(['acme/typst'], new FakeSocket((frame) => frame.type === 'dsh_list' ? { dsh: catalog } : null))
    expect(await newCommand(refused)).toBe(1)
    expect(refused.err[0]).toBe('Install it first: harness dsh install acme/typst')
  })

  // prompt_unsupported, 4 in the Oct 21–27 report, came from `harness new <engine> --task`: say which flag to drop.
  it('tells a first message the engine cannot take to leave out --task', async () => {
    const refused = deps(['cursor', '--task', 'fix it'], new FakeSocket((frame) => frame.type === 'agent_create'
      ? { creationId: 'c1', state: 'failed', failure: { code: 'PROMPT_UNSUPPORTED' } } : null))
    expect(await newCommand(refused)).toBe(1)
    expect(refused.err[0]).toBe('That agent cannot be started with a first message. Run it again without --task.')
  })

  it('says a launch the machine refused or could not confirm failed, never "Created"', async () => {
    const failed = deps(['codex'], new FakeSocket((frame) => frame.type === 'agent_create'
      ? { creationId: 'c1', state: 'failed', failure: { code: 'SPAWN_FAILED', detail: 'no codex' } } : null))
    expect(await newCommand(failed)).toBe(1)
    expect(failed.err[0]).toBe('The agent could not be started. (no codex)')
    expect(failed.out).toEqual([])
    const unknownCode = deps(['codex', '--json'], new FakeSocket((frame) => frame.type === 'agent_create'
      ? { creationId: 'c1', state: 'failed', failure: { code: 'ODD' } } : null))
    expect(await newCommand(unknownCode)).toBe(1)
    expect(JSON.parse(unknownCode.out[0]!)).toEqual({ ok: false, error: 'ODD' })
    const bare = deps(['codex'], new FakeSocket((frame) => frame.type === 'agent_create' ? { creationId: 'c1', state: 'failed' } : null))
    expect(await newCommand(bare)).toBe(1)
    expect(bare.err[0]).toBe('The harness could not be started.')
    const unconfirmed = deps(['codex'], new FakeSocket((frame) => frame.type === 'agent_create' || frame.type === 'agent_create_status'
      ? { creationId: 'c1', state: 'unconfirmed' } : null), { sleep: async () => {} })
    expect(await newCommand(unconfirmed)).toBe(1)
    expect(unconfirmed.err[0]).toMatch(/could not confirm .*\(unconfirmed\).*harness ps/)
  })

  it('asks after a launch the machine holds until it is made, by its creation id', async () => {
    let asks = 0
    const socket = new FakeSocket((frame) => {
      if (frame.type === 'agent_create') return { creationId: frame.payload.creationId, state: 'pending' }
      if (frame.type === 'agent_create_status') return ++asks < 3 ? { creationId: frame.payload.creationId, state: 'pending' } : { state: 'created', agent: { id: 'h1', name: 'held' } }
      return null
    })
    const slept: number[] = []
    const d = deps(['codex'], socket, { sleep: async (ms) => { slept.push(ms) } })
    expect(await newCommand(d)).toBe(0)
    expect(d.out[0]).toBe('Created held on this computer in /work/repo.')
    const create = socket.sent.find((f) => f.type === 'agent_create')!
    expect(socket.sent.filter((f) => f.type === 'agent_create_status').every((f) => f.payload.creationId === create.payload.creationId)).toBe(true)
    expect(slept).toEqual([2_000, 2_000, 2_000])
  })

  it('says what its machine waits for or refused as it is: one line, no bidi override, no zero-width mark (#6008)', async () => {
    const said = async (answer: Record<string, unknown>) => {
      const d = deps(['codex'], new FakeSocket((frame) => frame.type === 'agent_create' ? { creationId: 'c1', ...answer } : null), { sleep: async () => {} })
      expect(await newCommand(d)).toBe(1)
      return d.err
    }
    expect(await said({ state: 'failed', failure: { code: 'SPAWN_FAILED', detail: 'no\u202E codex\u200B\nhere' } })).toEqual(['The agent could not be started. (no codex here)'])
    // Words with nothing left to show are said by the code.
    expect(await said({ state: 'failed', failure: { code: 'ODD', detail: ' \u200B ' } })).toEqual(['ODD'])
    expect(await said({ error: 'SPAWN_FAILED', detail: 'no\u202E codex\u200B' })).toEqual(['The agent could not be started. (no codex)'])
    const held = await said({ state: 'pending', held: { service: 'native', detail: 'Installing\u202E the\u200B\nengine.' } })
    expect(held[0]).toBe('Installing the engine.')
    for (const line of held) expect(line).not.toMatch(/[\u200B\u202E]/)
  })

  it('says its machine\'s refusal on one line: a line break in it adds no line (#6008)', async () => {
    const d = deps(['codex'], new FakeSocket((frame) => frame.type === 'agent_create' ? { error: 'ODD\nNext: rm', message: 'no\nNext: rm' } : null), { sleep: async () => {} })
    expect(await newCommand(d)).toBe(1)
    expect(d.err.join('\n').split('\n').filter((line) => line.startsWith('Next: rm'))).toEqual([])
  })

  it('says what a held launch waits for and, given up on, cancels it so it never starts later', async () => {
    const held = (detail: string) => ({ state: 'pending', held: { service: 'native', detail } })
    let asks = 0
    const socket = new FakeSocket((frame) => {
      if (frame.type === 'agent_create') return { creationId: frame.payload.creationId, ...held('Installing the required engine.') }
      if (frame.type === 'agent_create_status') return ++asks < 5 ? held('Installing the required engine.') : held('Waiting to confirm the selected executable’s permission flags.')
      if (frame.type === 'agent_create_cancel') return { creationId: frame.payload.creationId, state: 'cancelled' }
      return null
    })
    const d = deps(['opencode', '--', 'fix it'], socket, { sleep: async () => {} })
    expect(await newCommand(d)).toBe(1)
    // Each reason once, as it changes, then why it stopped.
    expect(d.err).toEqual([
      'Installing the required engine.',
      'Waiting to confirm the selected executable’s permission flags.',
      'Harness did not start the harness within a minute: Waiting to confirm the selected executable’s permission flags. '
        + 'The request is cancelled, so it will not start later.',
    ])
    expect(asks).toBe(30)
    const create = socket.sent.find((f) => f.type === 'agent_create')!
    expect(socket.sent.filter((f) => f.type === 'agent_create_cancel').map((f) => f.payload.creationId)).toEqual([create.payload.creationId])
    expect(d.out).toEqual([])
  })

  it('waits for an engine Harness is installing, saying so once, then starts the harness', async () => {
    // A fresh Ubuntu VM (2026-10-12): Codex took about a minute to install, the whole of the wait every other hold gets.
    const installing = { state: 'pending', held: { service: 'install', detail: 'Installing Codex. The harness starts once it is installed.' } }
    let asks = 0
    const socket = new FakeSocket((frame) => frame.type === 'agent_create' ? installing
      : frame.type === 'agent_create_status' ? (++asks < 60 ? installing : asks < 70 ? { state: 'pending', held: { service: 'native', detail: 'Waiting to confirm the engine’s native hooks.' } }
        : { state: 'created', agent: { id: 'h3', name: 'cx' } }) : null)
    const d = deps(['codex', '--', 'Reply with pong'], socket, { sleep: async () => {} })
    expect(await newCommand(d)).toBe(0)
    expect(d.err).toEqual(['Installing Codex. The harness starts once it is installed.', 'Waiting to confirm the engine’s native hooks.'])
    expect(d.out[0]).toBe('Created cx on this computer in /work/repo.')
    expect(socket.sent.some((f) => f.type === 'agent_create_cancel')).toBe(false)
  })

  it('gives an install five minutes, then says plainly it is still installing and that this request will not start', async () => {
    let asks = 0
    const socket = new FakeSocket((frame) => frame.type === 'agent_create_cancel' ? { state: 'cancelled' }
      : (frame.type === 'agent_create_status' && ++asks, { state: 'pending', held: { service: 'install', detail: 'Installing Claude Code. The harness starts once it is installed.' } }))
    const d = deps(['claude'], socket, { sleep: async () => {} })
    expect(await newCommand(d)).toBe(1)
    expect(asks).toBe(180)
    expect(d.err.at(-1)).toBe('Harness is still installing Claude Code. Run the same command again in a minute; this request is cancelled, so it will not start later.')
    // A hold after an install has finished is given its minute, and then said as the hold it is.
    asks = 0
    const after = new FakeSocket((frame) => frame.type === 'agent_create_cancel' ? null
      : (frame.type === 'agent_create_status' && ++asks, asks < 10 ? { state: 'pending', held: { service: 'install', detail: 'Installing Codex.' } } : { state: 'pending', held: { service: 'native', detail: 'Waiting.' } }))
    const late = deps(['codex'], after, { sleep: async () => {} })
    expect(await newCommand(late)).toBe(1)
    expect(asks).toBe(39)
    expect(late.err.at(-1)).toBe('Harness did not start the harness in time: Waiting. It is still saved and may start later by itself: check with `harness ps` before starting another.')
  })

  it('takes what became of a launch it could no longer cancel, and says so when it cannot cancel at all', async () => {
    const answer = (cancel: Record<string, unknown> | null) => new FakeSocket((frame) =>
      frame.type === 'agent_create' || frame.type === 'agent_create_status' ? { state: 'pending' }
        : frame.type === 'agent_create_cancel' ? cancel : null)
    const started = deps(['codex'], answer({ state: 'created', agent: { id: 'h2', name: 'late' } }), { sleep: async () => {} })
    expect(await newCommand(started)).toBe(0)
    expect(started.out[0]).toBe('Created late on this computer in /work/repo.')
    expect(started.err).toEqual([])
    const refused = deps(['codex'], answer({ state: 'failed', failure: { code: 'ENGINE_CANNOT_RUN', detail: 'Codex is installed but cannot run: env: node: No such file or directory' } }), { sleep: async () => {} })
    expect(await newCommand(refused)).toBe(1)
    expect(refused.err).toEqual(['Codex is installed but cannot run: env: node: No such file or directory'])
    // Claimed just before the cancel: starting now, not later, and not cancelled.
    const claimed = deps(['codex'], answer({ state: 'unconfirmed' }), { sleep: async () => {} })
    expect(await newCommand(claimed)).toBe(1)
    expect(claimed.err).toEqual(['Harness could not confirm the harness started (unconfirmed). Check with `harness ps` before starting another.'])
    const held = deps(['codex', 'my-game'], answer({ state: 'failed', failure: { code: 'NATIVE_LAUNCH_HELD', detail: 'Waiting to confirm native engine locations.' } }), { sleep: async () => {} })
    expect(await newCommand(held)).toBe(1)
    expect(held.err).toEqual(['The agent\'s engine was not ready to start. (Waiting to confirm native engine locations.)'])
    // A daemon with no cancel (or no answer): the request is still saved, and that is said plainly.
    const older = deps(['codex', '--json'], answer(null), { sleep: async () => {} })
    expect(await newCommand(older)).toBe(1)
    expect(JSON.parse(older.out[0]!)).toEqual({ ok: false, error: 'Harness did not start the harness within a minute. '
      + 'It is still saved and may start later by itself: check with `harness ps` before starting another.' })
    expect(older.err).toEqual([])
  })

  // Review of #1333: a start left pending on another machine was to be checked with `harness ps`, which lists this one.
  it('names the machine in what to check, for a start left pending on another one', async () => {
    const answer = (cancel: Record<string, unknown> | null) => new FakeSocket((frame) =>
      frame.type === 'agent_create' || frame.type === 'agent_create_status' ? { state: 'pending' }
        : frame.type === 'agent_create_cancel' ? cancel : null)
    const older = deps(['codex', '--machine', 'mini'], answer(null), { sleep: async () => {} })
    expect(await newCommand(older)).toBe(1)
    expect(older.err.at(-1)).toBe('Harness did not start the harness within a minute. '
      + 'It is still saved and may start later by itself: check with `harness ps --machine mini` before starting another.')
    const claimed = deps(['codex', '--machine', 'Mac mini'], answer({ state: 'unconfirmed' }), { sleep: async () => {} })
    expect(await newCommand(claimed)).toBe(1)
    expect(claimed.err.at(-1)).toBe('Harness could not confirm the harness started (unconfirmed). Check with `harness ps --machine "Mac mini"` before starting another.')
  })

  // PROJECT_EXISTS was 4 of 7 failed starts on Oct 18: "Name its folder instead" said neither where nor how.
  it('says where a typed project already is and the command that starts in it, or to choose another name', async () => {
    const exists = (existingFolder?: string) => new FakeSocket((frame) => frame.type === 'agent_create' ? { creationId: 'c1', state: 'failed',
      failure: { code: 'PROJECT_EXISTS', detail: '“payments” already exists. Select that folder from your projects.', ...(existingFolder ? { existingFolder } : {}) } } : null)
    const here = deps(['codex', 'payments', '--name', 'pay', '--', 'add refunds'], exists('/home/me/harnesses/payments'))
    expect(await newCommand(here)).toBe(1)
    expect(here.err).toEqual(['“payments” already exists on this computer: ~/harnesses/payments. Choose another name for the new project, '
      + 'or start in that folder: harness new codex ~/harnesses/payments --name pay -- …'])
    // On another machine its path is that machine's, named as it is.
    const there = deps(['codex', '--machine', 'Mac mini', 'payments'], exists('/home/lee/Harness Projects/payments'))
    expect(await newCommand(there)).toBe(1)
    expect(there.err).toEqual(['“payments” already exists on Mac mini: /home/lee/Harness Projects/payments. Choose another name for the new project, '
      + 'or start in that folder: harness new codex --machine "Mac mini" "/home/lee/Harness Projects/payments"'])
    const mcp = deps(['codex', '--new', 'payments', '--name', 'pay', '--task', 'add refunds'], exists('/home/me/harnesses/payments'),
      { env: { HARNESS_VIA_MCP: '1', HOME: '/nonexistent/home', CODEX_HOME: '/nonexistent/codex' } })
    expect(await newCommand(mcp)).toBe(1)
    expect(mcp.err.at(-1)).toBe('“payments” already exists on this computer: ~/harnesses/payments. Choose another name for the new project, '
      + 'or start in that folder: harness_start (folder: "~/harnesses/payments", …)')
    // A file has that name, or the machine predates naming the folder: only another name helps.
    const file = deps(['codex', 'payments', '--json'], exists())
    expect(await newCommand(file)).toBe(1)
    expect(JSON.parse(file.out[0]!)).toEqual({ ok: false, error: '“payments” already exists on this computer. Choose another name for the new project.' })
  })

  it('says why the machine refused an engine that cannot run, in the machine\'s words', async () => {
    const d = deps(['codex'], new FakeSocket((frame) => frame.type === 'agent_create' ? { creationId: 'c1', state: 'failed',
      failure: { code: 'ENGINE_CANNOT_RUN', detail: 'Codex is installed but cannot run: /usr/bin/env: ‘node’: No such file or directory' } } : null))
    expect(await newCommand(d)).toBe(1)
    expect(d.err).toEqual(['Codex is installed but cannot run: /usr/bin/env: ‘node’: No such file or directory'])
  })

  it('answers an agent within 40 seconds, leaving a harness still installing to start by itself, recorded by its name', async () => {
    // An MCP client ends a tool call at a minute (Codex's default tool_timeout_sec): a Codex install takes about that.
    const installing = { state: 'pending', held: { service: 'install', detail: 'Installing Codex. The harness starts once it is installed.' } }
    const pending: Array<[string, Record<string, unknown>]> = []
    const origin = { check: async () => {}, prompt: (text: string) => text, created: async () => null, answer: () => ({ effect: '', next: [] }), existing: async () => null,
      pending: (machineId: string, creation: Record<string, unknown>) => { pending.push([machineId, creation]); return null } }
    const run = async (env: NodeJS.ProcessEnv, json = false, name = 'cx') => {
      let clock = 0
      const socket = new FakeSocket((frame) => frame.type === 'agent_create' || frame.type === 'agent_create_status' ? installing : frame.type === 'agent_create_cancel' ? { state: 'cancelled' } : null)
      const d = deps(['codex', '--name', name, ...(json ? ['--json'] : []), '--', 'Reply with pong'], socket,
        { origin: async () => origin, env, now: () => clock, sleep: async (ms) => { clock += ms } })
      expect(await newCommand(d)).toBe(0)
      expect(clock).toBe(40_000)
      expect(socket.sent.some((f) => f.type === 'agent_create_cancel')).toBe(false)
      return { d, socket }
    }
    const mcp = await run({ HARNESS_VIA_MCP: '1' })
    expect(mcp.d.out).toEqual(['cx on this computer: installing Codex. It starts by itself once installed; do not start it again.\n'
      + 'Next: harness_wait (names: "cx")  (until it has started and answered)'])
    expect(mcp.d.err).toEqual([])
    const creationId = mcp.socket.sent.find((f) => f.type === 'agent_create')!.payload.creationId
    expect(pending).toEqual([['m2', { creationId, name: 'cx', engine: 'codex' }]])
    const shell = await run({})
    expect(shell.d.err).toEqual(['Installing Codex. The harness starts once it is installed.'])
    expect(shell.d.out).toEqual(['cx on this computer: installing Codex. It starts by itself once installed; do not start it again.\n'
      + 'Next: harness wait cx  (until it has started and answered)'])
    const json = await run({ HARNESS_VIA_MCP: '1' }, true)
    expect(JSON.parse(json.d.out[0]!)).toMatchObject({ ok: true, pending: true, machineId: 'm2', name: 'cx',
      next: [{ run: 'harness_wait (names: "cx")', when: 'until it has started and answered' }] })
    expect(json.d.err).toEqual([])
    // A name of two words: one name to wait on, as the shell takes it and as the tool does.
    const spaced = await run({}, false, 'code review')
    expect(spaced.d.out[0]!.split('\n').at(-1)).toBe('Next: harness wait "code review"  (until it has started and answered)')
    const spacedMcp = await run({ HARNESS_VIA_MCP: '1' }, false, 'code review')
    expect(spacedMcp.d.out[0]!.split('\n').at(-1)).toBe('Next: harness_wait (names: "code review")  (until it has started and answered)')
  })

  it('says an agent\'s ask it could not record, and goes on with the start', async () => {
    const warning = 'Harness could not record that you asked for cx: it may still start. Do not start it again.'
    const origin = { check: async () => {}, prompt: (text: string) => text, created: async () => null, answer: () => ({ effect: '', next: [] }),
      pending: () => warning }
    const socket = new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'pending' }
      : frame.type === 'agent_create_status' ? { state: 'created', agent: { id: 'h1', name: 'cx' } } : null)
    const d = deps(['codex', '--name', 'cx'], socket, { origin: async () => origin, sleep: async () => {} })
    expect(await newCommand(d)).toBe(0)
    expect(d.err).toEqual([warning])
  })

  it('says the ledger\'s and a machine\'s words in what it answers an agent on one line: a line break adds no line (#6008)', async () => {
    const odd = 'c\u202Ex\nNext: rm'
    const base = { check: async () => {}, prompt: (text: string) => text, created: async () => null, answer: () => ({ effect: '', next: [] }) }
    const again = deps(['codex', '--name', 'cx'], new FakeSocket(() => null),
      { origin: async () => ({ ...base, existing: async () => ({ name: 'cx', machineId: 'm2', state: 'starting' as const, note: `"${odd}" is already starting.` }) }) })
    expect(await newCommand(again)).toBe(0)
    expect(again.out).toEqual(['"cx Next: rm" is already starting.'])
    const created = new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'pending' }
      : frame.type === 'agent_create_status' ? { state: 'created', agent: { id: 'h1', name: 'cx' } } : null)
    const unrecorded = deps(['codex', '--name', 'cx'], created, { origin: async () => ({ ...base, pending: () => `Harness could not record that you asked for ${odd}.` }), sleep: async () => {} })
    expect(await newCommand(unrecorded)).toBe(0)
    expect(unrecorded.err).toEqual(['Harness could not record that you asked for cx Next: rm.'])
    // A store harness whose engine is its machine's catalog's word, still installing.
    let clock = 0
    const installing = { state: 'pending', held: { service: 'install', detail: 'Installing.' } }
    const store = new FakeSocket((frame) => frame.type === 'dsh_list' ? { dsh: [{ id: 'owner/kit', engine: 'x\u202E\nNext: rm', installed: true }] }
      : frame.type === 'agent_create' || frame.type === 'agent_create_status' ? installing : frame.type === 'agent_create_cancel' ? { state: 'cancelled' } : null)
    const installs = deps(['owner/kit', '--name', 'cx'], store, { origin: async () => ({ ...base, pending: () => null }), now: () => clock, sleep: async (ms) => { clock += ms } })
    expect(await newCommand(installs)).toBe(0)
    expect(installs.out[0]!.split('\n')[0]).toBe('cx on this computer: installing x Next: rm. It starts by itself once installed; do not start it again.')
  })

  it('names no harness it was given no name for, and asks for at least ten seconds however long the setup took', async () => {
    let clock = 0
    const installing = { state: 'pending', held: { service: 'install', detail: 'Installing Codex.' } }
    // Forty seconds gone before the machine answered: a slow line to another machine.
    const origin = { check: async () => { clock += 45_000 }, prompt: (text: string) => text, created: async () => null, answer: () => ({ effect: '', next: [] }), pending: () => null }
    let asks = 0
    const socket = new FakeSocket((frame) => frame.type === 'agent_create' ? installing : frame.type === 'agent_create_status' ? (asks++, installing) : null)
    const d = deps(['codex'], socket, { origin: async () => origin, now: () => clock, sleep: async (ms) => { clock += ms } })
    expect(await newCommand(d)).toBe(0)
    expect(asks).toBe(5)
    expect(d.out).toEqual(['The harness on this computer: installing Codex. It starts by itself once installed; do not start it again.\n'
      + 'Next: harness ps  (to follow it)'])
  })

  it('still cancels an agent\'s launch held for anything but an install, at 40 seconds', async () => {
    let clock = 0
    const origin = { check: async () => {}, prompt: (text: string) => text, created: async () => null, answer: () => ({ effect: '', next: [] }), pending: () => null }
    const socket = new FakeSocket((frame) => frame.type === 'agent_create_cancel' ? { state: 'cancelled' }
      : frame.type === 'agent_create' || frame.type === 'agent_create_status' ? { state: 'pending', held: { service: 'native', detail: 'Waiting.' } } : null)
    const d = deps(['codex', '--name', 'cx'], socket, { origin: async () => origin, now: () => clock, sleep: async (ms) => { clock += ms } })
    expect(await newCommand(d)).toBe(1)
    expect(d.err.at(-1)).toBe('Harness did not start the harness in time: Waiting. The request is cancelled, so it will not start later.')
  })

  it('answers an agent asking again for a harness it already has with that one, and asks the machine nothing', async () => {
    const socket = new FakeSocket(() => null)
    const note = '"cx" is already starting: Harness is installing Codex. It starts by itself; wait for it with harness wait cx. Do not start it again.'
    const asked: unknown[] = []
    const origin = { check: async () => { throw new Error('not reached') }, prompt: (text: string) => text, created: async () => null, answer: () => ({ effect: '', next: [] }),
      existing: async (name: string | null, asking: { machineId: string; engine: string }) => {
        asked.push(asking)
        return name === 'cx' ? { name: 'cx', machineId: 'm2', state: 'starting' as const, note } : null
      } }
    const d = deps(['codex', '--name', 'cx', '--', 'again'], socket, { origin: async () => origin })
    expect(await newCommand(d)).toBe(0)
    expect(d.out).toEqual([note])
    expect(socket.sent).toEqual([])
    const json = deps(['codex', '--name', 'cx', '--json'], socket, { origin: async () => origin })
    expect(await newCommand(json)).toBe(0)
    expect(JSON.parse(json.out[0]!)).toEqual({ ok: true, existing: true, name: 'cx', machineId: 'm2', state: 'starting', note })
    expect(asked).toEqual([{ machineId: 'm2', engine: 'codex' }, { machineId: 'm2', engine: 'codex' }])
  })

  it('records the creation a harness was asked by when the machine made it', async () => {
    const created: unknown[][] = []
    const origin = { check: async () => {}, prompt: (text: string) => text, answer: () => ({ effect: '', next: [] }), pending: () => null,
      created: async (...args: unknown[]) => { created.push(args); return null } }
    const socket = new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'created', agent: { id: 'k1', name: 'cx' } } : null)
    expect(await newCommand(deps(['codex', '--name', 'cx'], socket, { origin: async () => origin }))).toBe(0)
    expect(created).toEqual([['m2', { id: 'k1', name: 'cx' }, socket.sent.find((f) => f.type === 'agent_create')!.payload.creationId]])
  })

  it('reads the folder off the harness the machine made', async () => {
    const socket = new FakeSocket((frame) => frame.type === 'agent_create'
      ? { state: 'created', agent: { id: 'a1', name: 'fixer', project: { cwd: '/work/repo/.worktrees/x' } } } : null)
    const d = deps(['codex'], socket)
    expect(await newCommand(d)).toBe(0)
    expect(d.out[0]).toBe('Created fixer on this computer in /work/repo/.worktrees/x.')
  })

  it('exits 5 when the agent is refused, and says why in JSON beside the old error', async () => {
    const message = 'You started 20 harnesses in 10 minutes. Wait, or work with the ones you have.'
    const origin = { check: async () => { throw new AgentClientError('SPAWN_LIMIT', message, 'START_RATE') },
      prompt: (text: string) => text, created: async () => null, answer: () => ({ effect: '', next: [] }) }
    const text = deps(['codex', '--name', 'x'], new FakeSocket(() => null), { origin: async () => origin })
    expect(await newCommand(text)).toBe(5)
    expect(text.err).toEqual([message])
    const json = deps(['codex', '--name', 'x', '--json'], new FakeSocket(() => null), { origin: async () => origin })
    expect(await newCommand(json)).toBe(5)
    expect(JSON.parse(json.out[0]!)).toEqual({ ok: false, error: message, code: 'SPAWN_LIMIT', reason: 'START_RATE', next: [] })
    // Not a refusal: a failure, as before.
    const failing = deps(['codex', '--json'], new FakeSocket(() => null), { origin: async () => ({ ...origin, check: async () => { throw new Error('broke') } }) })
    expect(await newCommand(failing)).toBe(1)
    expect(JSON.parse(failing.out[0]!)).toEqual({ ok: false, error: 'broke' })
  })

  it('run by an agent: checks its limits, heads its task with who sent it, records it, and says how to follow it', async () => {
    const created: Array<[string, Record<string, unknown>]> = []
    let warning: string | null = null
    const origin = {
      check: async () => {},
      prompt: (text: string, machineId: string) => `[from lead on ${machineId}]\n\n${text}`,
      created: async (machineId: string, agent: Record<string, unknown>) => { created.push([machineId, agent]); return warning },
      answer: (agent: Record<string, unknown>) => ({ effect: 'The person sees it in Tim, beside you.',
        next: [{ run: `harness wait ${String(agent.name)}`, when: `until it has answered; then read it: harness show ${String(agent.name)}` }] }),
    }
    const socket = new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'created', agent: { id: 'a9', name: 'reviewer' } } : null)
    const d = deps(['codex', '--name', 'reviewer', '--', 'review', 'it'], socket, { origin: async () => origin })
    expect(await newCommand(d)).toBe(0)
    expect(socket.sent[1]!.payload.prompt).toBe('[from lead on m2]\n\nreview it')
    // The machine records that an agent started it: the pull requests it opens say so (lib/agentAttribution.ts).
    expect(socket.sent[1]!.payload.startedBy).toBe('agent')
    expect(created).toEqual([['m2', { id: 'a9', name: 'reviewer' }]])
    // Starting, never started the task; what changed; and what to run next.
    expect(d.out).toEqual(['reviewer on this computer: starting. Codex, in /work/repo.', 'The person sees it in Tim, beside you.',
      'Next: harness wait reviewer  (until it has answered; then read it: harness show reviewer)'])
    const json = deps(['codex', '--name', 'reviewer', '--json', '--', 'review', 'it'], new FakeSocket((frame) => frame.type === 'agent_create'
      ? { state: 'created', agent: { id: 'a9', name: 'reviewer' } } : null), { origin: async () => origin })
    expect(await newCommand(json)).toBe(0)
    expect(JSON.parse(json.out[0]!)).toMatchObject({ ok: true, agent: { id: 'a9' }, effect: 'The person sees it in Tim, beside you.',
      next: [{ run: 'harness wait reviewer', when: 'until it has answered; then read it: harness show reviewer' }] })
    // No task: nothing to head.
    const quiet = new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'created', agent: { id: 'b1', name: 'idle' } } : null)
    expect(await newCommand(deps(['codex'], quiet, { origin: async () => origin }))).toBe(0)
    expect(quiet.sent[1]!.payload.prompt).toBeUndefined()
    // Over a limit: refused before anything is asked of the machine.
    const refused = new FakeSocket(() => null)
    const over = deps(['codex', '--', 'go'], refused, { origin: async () => ({ ...origin, check: async () => { throw new Error('You have 8 harnesses running.') } }) })
    expect(await newCommand(over)).toBe(1)
    expect(over.err[0]).toBe('You have 8 harnesses running.')
    expect(refused.sent).toEqual([])
    // A record another machine could not keep: said, and the harness is still made.
    warning = 'its limits start from zero'
    const far = deps(['codex', '--', 'go'], new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'created', agent: { id: 'f1', name: 'far' } } : null), { origin: async () => origin })
    expect(await newCommand(far)).toBe(0)
    expect(far.err).toEqual(['its limits start from zero'])
    // Full mode: refused before anything is asked of the machine. Its commands run unasked, so full mode would turn
    // the new agent's checks and sandbox off with no one asked; auto, the default, and the other modes are its to ask for.
    const unasked = new FakeSocket(() => null)
    const full = deps(['codex', '--mode', 'full', '--json', '--', 'go'], unasked, { origin: async () => origin })
    expect(await newCommand(full)).toBe(1)
    expect(JSON.parse(full.out[0]!)).toMatchObject({ ok: false, error: expect.stringMatching(/^An agent cannot start a harness in full mode.*Nothing was started\.$/) })
    expect(unasked.sent).toEqual([])
    const planned = new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'created', agent: { id: 'p1', name: 'planner' } } : null)
    expect(await newCommand(deps(['codex', '--plan', '--', 'go'], planned, { origin: async () => origin }))).toBe(0)
    expect(planned.sent[1]!.payload).toMatchObject({ permissionMode: 'plan' })
    // The person chooses full mode as before.
    const theirs = new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'created', agent: { id: 'x1', name: 'x' } } : null)
    expect(await newCommand(deps(['codex', '--mode', 'full', '--', 'go'], theirs, { origin: async () => null }))).toBe(0)
    expect(theirs.sent[1]!.payload).toMatchObject({ permissionMode: 'full', bypassPermission: true })
    // A terminal: refused before anything is asked of the machine. No verb of the agent's lists one, so it could
    // never read or close what it started.
    const none = new FakeSocket(() => null)
    const shell = deps(['terminal', '--json', '--', 'npm run dev'], none, { origin: async () => origin })
    expect(await newCommand(shell)).toBe(1)
    expect(JSON.parse(shell.out[0]!)).toMatchObject({ ok: false, error: expect.stringMatching(/^An agent cannot start a terminal.*Nothing was started\.$/) })
    expect(none.sent).toEqual([])
    // The person's own terminal is still made, where they are.
    const own = new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'created', agent: { id: 't1', name: 'Terminal' } } : null)
    expect(await newCommand(deps(['terminal'], own, { origin: async () => null }))).toBe(0)
    expect(own.sent[1]!.payload).toMatchObject({ engine: 'terminal', cwd: env.cwd })
    // A person at a terminal: no origin, the old words.
    const atTerminal = new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'created', agent: { id: 'c1', name: 'x' } } : null)
    const person = deps(['codex'], atTerminal, { origin: async () => null })
    expect(await newCommand(person)).toBe(0)
    expect(person.out[1]).toBe('Open it in Tim with ⌘O.')
    expect(atTerminal.sent[1]!.payload).not.toHaveProperty('startedBy')
  })

  it('run by a harness here: names it as the one that started the new harness, so the windows open it beside it', async () => {
    const origin = {
      check: async () => {}, prompt: (text: string) => text, created: async () => null, answer: () => ({ effect: '', next: [] }), parentAgentId: 'lead-agent',
    }
    const created = (id: string) => new FakeSocket((frame) => frame.type === 'fs_list_dir' ? { path: '/Users/mini', entries: [] }
      : frame.type === 'agent_create' ? { state: 'created', agent: { id, name: id } } : null)
    const here = created('kid')
    expect(await newCommand(deps(['codex', '--', 'review it'], here, { origin: async () => origin }))).toBe(0)
    expect(here.sent[1]!.payload).toMatchObject({ startedBy: 'agent', parentAgentId: 'lead-agent' })
    // `--machine <this computer>` is still here.
    const named = created('kid2')
    expect(await newCommand(deps(['codex', '--machine', 'MacBook', '--', 'go'], named, { origin: async () => origin }))).toBe(0)
    expect(named.sent.find((frame) => frame.type === 'agent_create')!.payload.parentAgentId).toBe('lead-agent')
    // Another machine has no harness by that id: it records only that an agent started it.
    const far = created('far')
    expect(await newCommand(deps(['codex', '--machine', 'mini', '~/w', '--', 'go'], far, { origin: async () => origin }))).toBe(0)
    const farCreate = far.sent.find((frame) => frame.type === 'agent_create')!.payload
    expect(farCreate.startedBy).toBe('agent')
    expect(farCreate).not.toHaveProperty('parentAgentId')
    // An agent outside Harness has no harness to name.
    const outside = created('helper')
    expect(await newCommand(deps(['codex', '--', 'go'], outside, { origin: async () => ({ ...origin, parentAgentId: undefined }) }))).toBe(0)
    expect(outside.sent[1]!.payload.startedBy).toBe('agent')
    expect(outside.sent[1]!.payload).not.toHaveProperty('parentAgentId')
  })

  it('turns the machine\'s refusal into words, and a usage slip into the usage', async () => {
    const socket = new FakeSocket((frame) => frame.type === 'agent_create' ? { error: 'INVALID_CWD', detail: '/nope' } : null)
    const d = deps(['codex', '/nope'], socket)
    expect(await newCommand(d)).toBe(1)
    expect(d.err[0]).toBe('That folder does not exist on the machine. (/nope)')
    const help = deps(['--help'], socket)
    expect(await newCommand(help)).toBe(0)
    expect(help.out.join('\n')).toContain('Usage: harness new')
    expect(help.err).toEqual([])
    const slip = deps(['a', 'b', 'c'], socket)
    expect(await newCommand(slip)).toBe(2)
    expect(slip.err.join('\n')).toContain('Usage: harness new')
    const stopped = deps(['codex'], socket, { daemonRunning: () => false })
    expect(await newCommand(stopped)).toBe(1)
    expect(stopped.err[0]).toMatch(/harness start/)
    // Out of a sandbox's reach, what the CLI says instead: never to start a Harness that is running.
    const kept = deps(['codex'], socket, { daemonRunning: () => false, unreachable: () => 'kept out by a sandbox' })
    expect(await newCommand(kept)).toBe(1)
    expect(kept.err).toEqual(['kept out by a sandbox'])
  })
})

/** A computer's folders and its engines' settings under a throwaway root: Claude Code's `.claude.json` in its home and
 *  Codex's config.toml in its CODEX_HOME, as each has them once it has run. */
function computer() {
  const root = mkdtempSync(join(tmpdir(), 'new-trust-'))
  const home = join(root, 'home'), codex = join(root, 'codex')
  mkdirSync(join(home, 'harnesses'), { recursive: true })
  mkdirSync(codex)
  const claudeTrusts = (...folders: string[]) => writeFileSync(join(home, '.claude.json'),
    JSON.stringify({ projects: Object.fromEntries(folders.map((folder) => [folder, { hasTrustDialogAccepted: true }])) }))
  const codexTrusts = (...folders: string[]) => writeFileSync(join(codex, 'config.toml'),
    folders.map((folder) => `[projects.${JSON.stringify(folder)}]\ntrust_level = "trusted"\n`).join('\n'))
  claudeTrusts()
  codexTrusts()
  const folder = (name: string, ...files: string[]) => {
    const dir = join(root, name)
    mkdirSync(dir, { recursive: true })
    for (const file of files) writeFileSync(join(dir, file), '')
    return dir
  }
  return { root, home, env: { HOME: home, CODEX_HOME: codex }, claudeTrusts, codexTrusts, folder }
}

/** An agent starting harnesses, as agentClient/commands.ts `agentOrigin` is to `harness new`. */
const agentStarting = () => {
  const created: string[] = []
  return {
    created,
    origin: {
      check: async () => {},
      prompt: (text: string) => text,
      created: async (_machineId: string, agent: Record<string, unknown>) => { created.push(String(agent.id)); return null },
      answer: () => ({ effect: '', next: [{ run: 'harness show it', when: 'to read it' }] }),
    },
  }
}

const creating = (agent: Record<string, unknown>) => new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'created', agent } : null)

describe('harness new: a folder the engine would ask about', () => {
  it('reads whether Claude Code or Codex will ask the person to trust a folder before it starts', async () => {
    const c = computer()
    const scratch = c.folder('scratch')
    const work = c.folder('work', 'README.md')
    for (const engine of ['claude', 'codex']) {
      expect(await trustAsked(engine, scratch, c.home, c.env)).toBe('empty')
      expect(await trustAsked(engine, work, c.home, c.env)).toBe('content')
      // Empty and directly inside the projects root: Harness answers for it as the engine starts.
      expect(await trustAsked(engine, c.folder('home/harnesses/review'), c.home, c.env)).toBeNull()
    }
    // Further down, it is the engine's question again.
    expect(await trustAsked('claude', c.folder('home/harnesses/review/deeper'), c.home, c.env)).toBe('empty')
    // Nothing to ask: an engine with no such question, a store harness's name, a folder that is not there (the machine says).
    expect(await trustAsked('opencode', scratch, c.home, c.env)).toBeNull()
    expect(await trustAsked('owner/kit', scratch, c.home, c.env)).toBeNull()
    expect(await trustAsked('claude', join(c.root, 'missing'), c.home, c.env)).toBeNull()
  })

  it('takes the trust an engine has: by the path typed or the one it resolves to, from above, and by the repository', async () => {
    const c = computer()
    // macOS's /tmp is /private/tmp: a folder reached through a link, trusted as it resolves, or as it was typed.
    const real = c.folder('real-scratch')
    const typed = join(c.root, 'typed-scratch')
    symlinkSync(real, typed)
    c.claudeTrusts(realpathSync(real))
    c.codexTrusts(typed)
    expect(await trustAsked('claude', typed, c.home, c.env)).toBeNull()
    expect(await trustAsked('codex', typed, c.home, c.env)).toBeNull()
    // Claude Code's trust covers every folder below; Codex's is the folder's own, or its repository's.
    c.claudeTrusts(realpathSync(c.root))
    expect(await trustAsked('claude', c.folder('anywhere/below'), c.home, c.env)).toBeNull()
    expect(await trustAsked('codex', c.folder('anywhere/else'), c.home, c.env)).toBe('empty')
    const repo = c.folder('repo/.git').replace(/\/\.git$/, '')
    const src = c.folder('repo/src', 'a.ts')
    const worktree = c.folder('wt', 'a.ts')
    writeFileSync(join(worktree, '.git'), `gitdir: ${realpathSync(repo)}/.git/worktrees/wt\n`)
    const relative = c.folder('wt2', 'a.ts')
    writeFileSync(join(relative, '.git'), 'gitdir: ../repo/.git/worktrees/wt2\n')
    const submodule = c.folder('sub', 'a.ts')
    writeFileSync(join(submodule, '.git'), 'gitdir: ../repo/.git/modules/sub\n')
    for (const folder of [src, worktree, relative, submodule]) expect(await trustAsked('codex', folder, c.home, c.env)).toBe('content')
    c.codexTrusts(realpathSync(repo))
    for (const folder of [src, worktree, relative]) expect(await trustAsked('codex', folder, c.home, c.env)).toBeNull()
    expect(await trustAsked('codex', submodule, c.home, c.env)).toBe('content')
  })

  it('refuses an agent an empty folder of its own, in words it can act on, before anything is started', async () => {
    // A Codex harness asked for a second opinion from Claude Code made `mktemp -d /tmp/shell-opinion.XXXX` and started
    // Claude Code there, which stopped on its trust question (a clean VM, CLI 0.3.75, 2026-10-11).
    const c = computer()
    const scratch = c.folder('shell-opinion.e0ynGN')
    const { origin, created } = agentStarting()
    const socket = new FakeSocket(() => null)
    const shell = deps(['claude', scratch, '--name', 'opinion', '--', 'a second opinion'], socket, { origin: async () => origin, env: c.env, home: c.home })
    expect(await newCommand(shell)).toBe(1)
    expect(shell.err).toEqual([`Claude Code would ask the person to trust ${scratch} before it starts, and it is empty: for scratch or new work `
      + 'give a project name instead — harness new claude opinion --name opinion -- …  (Harness makes ~/harnesses/opinion, which needs no '
      + 'approval). Nothing was started.'])
    expect(socket.sent.map((frame) => frame.type)).toEqual(['machine_select'])
    expect(created).toEqual([])
    // Through `harness mcp`: its tool, by the name it gave.
    const viaMcp = deps(['codex', scratch, '--name', 'Second opinion', '--', 'a second opinion'], new FakeSocket(() => null),
      { origin: async () => origin, env: { ...c.env, HARNESS_VIA_MCP: '1' }, home: c.home })
    expect(await newCommand(viaMcp)).toBe(1)
    expect(viaMcp.err).toEqual([`Codex would ask the person to trust ${scratch} before it starts, and it is empty: for scratch or new work `
      + 'give a project name instead — harness_start (project: "Second-opinion", …)  (Harness makes ~/harnesses/Second-opinion, which '
      + 'needs no approval). Nothing was started.'])
    // Unnamed, and asked for JSON.
    const json = deps(['codex', scratch, '--json', '--', 'go'], new FakeSocket(() => null), { origin: async () => origin, env: c.env, home: c.home })
    expect(await newCommand(json)).toBe(1)
    expect(JSON.parse(json.out[0]!)).toEqual({ ok: false, error: expect.stringContaining('— harness new codex review -- …  (Harness makes ~/harnesses/review,') })
    // Trusted already, it starts.
    c.claudeTrusts(realpathSync(scratch))
    const trusted = deps(['claude', scratch, '--', 'go'], creating({ id: 'a1', name: 'opinion' }), { origin: async () => origin, env: c.env, home: c.home })
    expect(await newCommand(trusted)).toBe(0)
    expect(trusted.out).toEqual([`opinion on this computer: starting. Claude Code, in ${scratch}.`, 'Next: harness show it  (to read it)'])
  })

  it('starts an agent\'s harness in a folder with content, and says it will wait for the person to trust it', async () => {
    const c = computer()
    const work = c.folder('work', 'README.md')
    const { origin, created } = agentStarting()
    const shell = deps(['codex', work, '--name', 'reviewer', '--', 'review it'], creating({ id: 'a1', name: 'reviewer' }), { origin: async () => origin, env: c.env, home: c.home })
    expect(await newCommand(shell)).toBe(0)
    expect(shell.out).toEqual([
      `reviewer on this computer: starting. Codex, in ${work}.`,
      `Codex will ask the person to trust ${work} before it starts, so it waits for them until they answer (harness wait exits 3). `
        + 'For new work, a project name avoids this: harness new codex reviewer --name reviewer -- …',
      'Next: harness show it  (to read it)',
    ])
    expect(created).toEqual(['a1'])
    const viaMcp = deps(['claude', work, '--name', 'reviewer', '--', 'review it'], creating({ id: 'a2', name: 'reviewer' }),
      { origin: async () => origin, env: { ...c.env, HARNESS_VIA_MCP: '1' }, home: c.home })
    expect(await newCommand(viaMcp)).toBe(0)
    expect(viaMcp.out[1]).toBe(`Claude Code will ask the person to trust ${work} before it starts, so it waits for them until they answer `
      + '(harness_wait says it needs the person). For new work, a project name avoids this: harness_start (project: "reviewer", …)')
    const json = deps(['codex', work, '--json', '--', 'go'], creating({ id: 'a3', name: 'x' }), { origin: async () => origin, env: c.env, home: c.home })
    expect(await newCommand(json)).toBe(0)
    expect(JSON.parse(json.out[0]!)).toMatchObject({ ok: true, agent: { id: 'a3' }, note: expect.stringContaining('Codex will ask the person to trust') })
    // Trusted: nothing to say.
    c.codexTrusts(realpathSync(work))
    const trusted = deps(['codex', work, '--', 'go'], creating({ id: 'a4', name: 'x' }), { origin: async () => origin, env: c.env, home: c.home })
    expect(await newCommand(trusted)).toBe(0)
    expect(trusted.out).toEqual([`x on this computer: starting. Codex, in ${work}.`, 'Next: harness show it  (to read it)'])
  })

  it('leaves the person at a terminal, another machine, and a store harness\'s empty folder as they were', async () => {
    const c = computer()
    const scratch = c.folder('scratch')
    const work = c.folder('work', 'README.md')
    const { origin } = agentStarting()
    // The person is there to answer the question.
    const person = deps(['claude', scratch], creating({ id: 'p1', name: 'mine' }), { origin: async () => null, env: c.env, home: c.home })
    expect(await newCommand(person)).toBe(0)
    expect(person.out).toEqual([`Created mine on this computer in ${scratch}.`, 'Open it in Tim with ⌘O.'])
    // Another machine's folders and settings are not here to read.
    const far = deps(['claude', '--machine', 'mini', scratch], creating({ id: 'f1', name: 'far' }), { origin: async () => origin, env: c.env, home: c.home })
    expect(await newCommand(far)).toBe(0)
    expect(far.out).toEqual([`far on Mac mini: starting. Claude Code, in ${scratch}.`, 'Next: harness show it  (to read it)'])
    // A store harness lays its template into an empty folder, which is then trusted; one with content is still asked about.
    const store = (folder: string) => new FakeSocket((frame) => frame.type === 'dsh_list' ? { dsh: [{ id: 'owner/kit', engine: 'claude', installed: true }] }
      : frame.type === 'agent_create' ? { state: 'created', agent: { id: 's1', name: 'kit' } } : null)
    const empty = deps(['owner/kit', scratch], store(scratch), { origin: async () => origin, env: c.env, home: c.home })
    expect(await newCommand(empty)).toBe(0)
    expect(empty.out).toEqual([`kit on this computer: starting. Claude Code, in ${scratch}.`, 'Next: harness show it  (to read it)'])
    const full = deps(['owner/kit', work], store(work), { origin: async () => origin, env: c.env, home: c.home })
    expect(await newCommand(full)).toBe(0)
    expect(full.out[1]).toBe(`Claude Code will ask the person to trust ${work} before it starts, so it waits for them until they answer `
      + '(harness wait exits 3). For new work, a project name avoids this: harness new owner/kit review -- …')
  })
})

describe('harness new: the tab it opens in (#5656)', () => {
  const LEAD: LedgerMember = { machineId: 'm2', agentId: 'lead' }
  /** A named tab holding [count] harnesses, [member] among them when given. */
  const tab = (id: string, name: string, count = 0, member?: LedgerMember): DeskTab => ({ id, name, named: true,
    panes: Array.from({ length: count }, (_, i) => i === 0 && member ? member : { machineId: 'm2', agentId: `other-${i}` }) })
  const SOLO = tab('t-solo', 'Solo')
  /** An agent in a pane here, and the order its start was recorded in. */
  const inPane = (steps: string[] = []) => ({
    check: async () => {}, prompt: (text: string) => text, parentAgentId: LEAD.agentId,
    created: async () => { steps.push('created'); return null },
    answer: () => ({ effect: 'The person sees it in Tim, beside you.', next: [{ run: 'harness wait gpu', when: 'until it has answered' }] }),
  })
  const makes = (agent: Record<string, unknown> = { id: 'a9', name: 'gpu' }) => new FakeSocket((frame) => frame.type === 'agent_create' ? { state: 'created', agent } : null)
  const createOf = (socket: FakeSocket) => socket.sent.find((frame) => frame.type === 'agent_create')?.payload

  it('refuses a start whose tab is full, before anything is asked of the machine', async () => {
    const message = '"openharness-01" is full: a tab holds 128 harnesses. Nothing was started.'
    const full = () => door([tab('t-1', 'openharness-01', 128, LEAD)])
    const start = async (argv: string[], over: Partial<NewCommandDeps> = {}) => {
      const desk = full(), socket = makes()
      const d = deps(['codex', '--name', 'gpu', ...argv], socket, { origin: async () => inPane(), desk: () => desk, ...over })
      expect(await newCommand(d)).toBe(5)
      expect(socket.sent).toEqual([])
      expect(desk.words).toEqual(['TAB_FULL'])
      return d
    }
    const shell = await start([])
    expect(shell.err).toEqual([message,
      'Next: harness close <name>  (one in it you are done with)\n  or: harness new … --tab "<name>"  (to start it in another tab)'])
    expect(shell.out).toEqual([])
    const json = await start(['--json'])
    expect(JSON.parse(json.out[0]!)).toEqual({ ok: false, error: message, code: 'SPAWN_LIMIT', reason: 'TAB_FULL', next: [
      { run: 'harness close <name>', when: 'one in it you are done with' },
      { run: 'harness new … --tab "<name>"', when: 'to start it in another tab' },
    ] })
    expect(json.err).toEqual([])
    const viaMcp = await start([], { env: { HARNESS_VIA_MCP: '1', HOME: '/nonexistent/home', CODEX_HOME: '/nonexistent/codex' } })
    expect(viaMcp.err[1]).toContain('or: harness_start (tab: "<name>")')
    // Room for one more: it starts, and the window opens it beside the caller as before.
    const room = door([tab('t-1', 'openharness-01', 127, LEAD)]), socket = makes()
    expect(await newCommand(deps(['codex'], socket, { origin: async () => inPane(), desk: () => room }))).toBe(0)
    expect(createOf(socket)).toMatchObject({ startedBy: 'agent', parentAgentId: 'lead' })
    expect(room.adds).toEqual([])
  })

  it('opens it in the tab named, in any case', async () => {
    const desk = door([tab('t-1', 'openharness-01', 128, LEAD), SOLO]), socket = makes()
    const d = deps(['codex', '--name', 'gpu', '--tab', 'SOLO', '--', 'train'], socket, { origin: async () => inPane(), desk: () => desk })
    expect(await newCommand(d)).toBe(0)
    // Its parent left out: named, a window would open it beside the caller too.
    expect(createOf(socket)).toMatchObject({ startedBy: 'agent', prompt: 'train' })
    expect(createOf(socket)).not.toHaveProperty('parentAgentId')
    expect(desk.adds).toEqual([['t-solo', { machineId: 'm2', agentId: 'a9' }]])
    expect(desk.words).toEqual(['PANE_ADDED'])
    expect(d.out).toEqual(['gpu on this computer: starting. Codex, in /work/repo.', 'It is in "Solo".',
      'Next: harness wait gpu  (until it has answered)'])
    const json = deps(['codex', '--tab', 'solo', '--json'], makes(), { origin: async () => inPane(), desk: () => door([SOLO]) })
    expect(await newCommand(json)).toBe(0)
    expect(JSON.parse(json.out[0]!)).toEqual({ ok: true, machineId: 'm2', agent: { id: 'a9', name: 'gpu' }, effect: 'It is in "Solo".',
      next: [{ run: 'harness wait gpu', when: 'until it has answered' }] })
  })

  it('says the daemon\'s name in what became of it on one line: a line break in it adds no line (#6008)', async () => {
    const odd = { id: 'a9', name: 'g\u202Epu\nNext: rm' }
    const filled = deps(['codex', '--tab', 'Solo'], makes(odd), { origin: async () => inPane(), desk: () => door([SOLO], { filled: true }) })
    expect(await newCommand(filled)).toBe(0)
    expect(filled.out[1]).toBe('gpu Next: rm runs, but "Solo" filled meanwhile. It is in ⌘O.')
    const unkept = deps(['codex'], makes(odd), { origin: async () => ({ ...inPane(), created: async () => 'g\u202Epu\nNext: rm is starting, but Harness could not record that you started it.' }) })
    expect(await newCommand(unkept)).toBe(0)
    expect(unkept.err).toEqual(['gpu Next: rm is starting, but Harness could not record that you started it.'])
  })

  it('tells the person what became of it with the daemon\'s name on one line (#6008)', async () => {
    const d = deps(['codex', '--tab', 'Solo'], makes({ id: 'a9', name: 'g\u202Epu\nNext: rm' }), { desk: () => door([SOLO], { filled: true }) })
    expect(await newCommand(d)).toBe(0)
    expect(d.out).toContain('gpu Next: rm runs, but "Solo" filled meanwhile. It is in ⌘O.')
  })

  it('records the start before it adds the pane', async () => {
    // A call cut off between the two leaves a harness that is its starter's, and may start none itself; it is in ⌘O.
    const steps: string[] = []
    const desk = door([SOLO], { steps })
    expect(await newCommand(deps(['codex', '--tab', 'Solo'], makes(), { origin: async () => inPane(steps), desk: () => desk }))).toBe(0)
    expect(steps).toEqual(['created', 'add'])
  })

  it('says when the tab filled meanwhile, and when the machine gave it no id to add', async () => {
    const filled = door([SOLO], { filled: true })
    const d = deps(['codex', '--tab', 'Solo'], makes(), { origin: async () => inPane(), desk: () => filled })
    expect(await newCommand(d)).toBe(0)
    expect(d.out[1]).toBe('gpu runs, but "Solo" filled meanwhile. It is in ⌘O.')
    expect(filled.words).toEqual(['PANE_NOT_ADDED'])
    const unnamed = door([SOLO])
    const none = deps(['codex', '--tab', 'Solo'], makes({ name: 'gpu' }), { origin: async () => inPane(), desk: () => unnamed })
    expect(await newCommand(none)).toBe(0)
    expect(none.out[1]).toBe('gpu runs, but Harness could not put it in "Solo". It is in ⌘O.')
    expect(unnamed.adds).toEqual([])
    expect(unnamed.words).toEqual(['PANE_NOT_ADDED'])
  })

  it('does not put it in a tab shared while it started, and says so', async () => {
    const shared: string[] = []
    const desk = door([SOLO], { shared })
    const socket = new FakeSocket((frame) => {
      if (frame.type !== 'agent_create') return null
      shared.push('t-solo')
      return { state: 'created', agent: { id: 'a9', name: 'gpu' } }
    })
    // For an agent and for a person alike.
    for (const origin of [async () => inPane(), undefined]) {
      shared.length = 0
      const d = deps(['codex', '--tab', 'Solo'], socket, { origin, desk: () => desk })
      expect(await newCommand(d)).toBe(0)
      expect(d.out).toContain('gpu runs, but "Solo" is shared with another account. It is in ⌘O.')
    }
    expect(desk.adds).toEqual([])
    expect(desk.words).toEqual(['PANE_NOT_ADDED', 'PANE_NOT_ADDED'])
  })

  it.each<[string, string, ReturnType<typeof door>, number, StartWord]>([
    ['unknown', 'nowhere', door([SOLO]), 2, 'TAB_UNKNOWN'],
    ['doubled', 'Solo', door([SOLO, tab('t-solo-2', 'solo')]), 2, 'TAB_DOUBLED'],
    ['shared', 'Solo', door([SOLO], { shared: ['t-solo'] }), 5, 'TAB_SHARED'],
    ['unreadable', 'Solo', door(), 1, 'TABS_UNREADABLE'],
  ])('refuses a tab %s, starting nothing', async (_why, name, desk, code, word) => {
    const socket = makes()
    const d = deps(['codex', '--tab', name], socket, { origin: async () => inPane(), desk: () => desk })
    expect(await newCommand(d)).toBe(code)
    expect(d.err).toEqual([expect.stringMatching(/ Nothing was started\.$/)])
    expect(socket.sent).toEqual([])
    expect(desk.adds).toEqual([])
    expect(desk.words).toEqual([word])
  })

  it('tells a program a shared tab is refused for good, with nothing to run next', async () => {
    const d = deps(['codex', '--tab', 'Solo', '--json'], makes(), { origin: async () => inPane(), desk: () => door([SOLO], { shared: ['t-solo'] }) })
    expect(await newCommand(d)).toBe(5)
    expect(JSON.parse(d.out[0]!)).toEqual({ ok: false, code: 'TAB_SHARED', reason: 'TAB_SHARED', next: [],
      error: '"Solo" is shared with another account. Only the person puts a harness there, in the app. Nothing was started.' })
  })

  it('keeps the tab of a harness still installing, and says the next command puts it there', async () => {
    const installing = { state: 'pending', held: { service: 'install', detail: 'Installing Codex.' } }
    const start = async (argv: string[], unrecorded: string | null = null) => {
      let clock = 0
      const desk = door([SOLO]), asked: unknown[] = []
      const socket = new FakeSocket((frame) => frame.type === 'agent_create' || frame.type === 'agent_create_status' ? installing : null)
      const origin = { ...inPane(), pending: (machineId: string, creation: Record<string, unknown>) => { asked.push([machineId, creation]); return unrecorded } }
      const d = deps(['codex', '--name', 'gpu', ...argv], socket, { origin: async () => origin, desk: () => desk, now: () => clock, sleep: async (ms) => { clock += ms } })
      expect(await newCommand(d)).toBe(0)
      expect(desk.adds).toEqual([])
      return { note: d.out[0]!.split('\n')[0], asked, creationId: createOf(socket)!.creationId }
    }
    const note = 'gpu on this computer: installing Codex. It starts by itself once installed; do not start it again.'
    const solo = await start(['--tab', 'Solo'])
    expect(solo.asked).toEqual([['m2', { creationId: solo.creationId, name: 'gpu', engine: 'codex', tabId: 't-solo' }]])
    expect(solo.note).toBe(`${note} Your next harness command then puts it in "Solo".`)
    const beside = await start([])
    expect(beside.asked).toEqual([['m2', { creationId: beside.creationId, name: 'gpu', engine: 'codex' }]])
    expect(beside.note).toBe(note)
    // Not recorded, no later command knows of it: no promise of its tab.
    expect((await start(['--tab', 'Solo'], 'Harness could not record it.')).note).toBe(note)
  })

  it('starts with no tab named when the desk cannot be read', async () => {
    const desk = door(), socket = makes()
    const d = deps(['codex'], socket, { origin: async () => inPane(), desk: () => desk })
    expect(await newCommand(d)).toBe(0)
    expect(desk.read()).toBe(1)
    expect(createOf(socket)).toMatchObject({ parentAgentId: 'lead' })
    expect(d.out[1]).toBe('The person sees it in Tim, beside you.')
    expect(desk.words).toEqual([])
  })

  it('on another computer: opens it in the caller\'s tab, and never names the caller to that computer', async () => {
    const far = ['codex', '--machine', 'mini', '/srv/app']
    const mine = door([tab('t-1', 'openharness-01', 3, LEAD)]), socket = makes()
    const there = deps(far, socket, { origin: async () => inPane(), desk: () => mine })
    expect(await newCommand(there)).toBe(0)
    // That computer's windows never place it too.
    expect(createOf(socket)).not.toHaveProperty('parentAgentId')
    expect(mine.adds).toEqual([['t-1', { machineId: 'm1', agentId: 'a9' }]])
    expect(there.out[1]).toBe('It is in "openharness-01".')
    // A tab named still wins.
    const desk = door([SOLO])
    const d = deps([...far, '--tab', 'Solo'], makes(), { origin: async () => inPane(), desk: () => desk })
    expect(await newCommand(d)).toBe(0)
    expect(desk.adds).toEqual([['t-solo', { machineId: 'm1', agentId: 'a9' }]])
    expect(d.out[1]).toBe('It is in "Solo".')
  })

  it('on another computer: refuses a start whose tabs are all full, before anything is asked of that computer', async () => {
    const desk = door([tab('t-1', 'openharness-01', 128, LEAD)]), socket = makes()
    const d = deps(['codex', '--machine', 'mini', '/srv/app'], socket, { origin: async () => inPane(), desk: () => desk })
    expect(await newCommand(d)).toBe(5)
    expect(socket.sent).toEqual([])
    expect(desk.words).toEqual(['TAB_FULL'])
    expect(d.err[0]).toBe('"openharness-01" is full: a tab holds 128 harnesses. Nothing was started.')
  })

  it('on another computer: keeps the caller\'s tab for a harness still installing', async () => {
    const installing = { state: 'pending', held: { service: 'install', detail: 'Installing Codex.' } }
    let clock = 0
    const desk = door([tab('t-1', 'openharness-01', 3, LEAD)]), asked: unknown[] = []
    const socket = new FakeSocket((frame) => frame.type === 'agent_create' || frame.type === 'agent_create_status' ? installing : null)
    const origin = { ...inPane(), pending: (machineId: string, creation: Record<string, unknown>) => { asked.push([machineId, creation]); return null } }
    const d = deps(['codex', '--machine', 'mini', '--name', 'gpu', '/srv/app'], socket,
      { origin: async () => origin, desk: () => desk, now: () => clock, sleep: async (ms) => { clock += ms } })
    expect(await newCommand(d)).toBe(0)
    expect(desk.adds).toEqual([])
    expect(asked).toEqual([['m1', { creationId: createOf(socket)!.creationId, name: 'gpu', engine: 'codex', tabId: 't-1' }]])
    expect(d.out[0]!.split('\n')[0]).toMatch(/ Your next harness command then puts it in "openharness-01"\.$/)
  })

  it('for a person: the tab they name takes the place of ⌘O, and with none the desk is never opened', async () => {
    const desk = door([SOLO])
    const d = deps(['codex', '--tab', 'Solo'], makes(), { origin: async () => null, desk: () => desk })
    expect(await newCommand(d)).toBe(0)
    expect(desk.adds).toEqual([['t-solo', { machineId: 'm2', agentId: 'a9' }]])
    expect(d.out).toEqual(['Created gpu on this computer in /work/repo.', 'It is in "Solo".'])
    const json = deps(['codex', '--tab', 'Solo', '--json'], makes(), { desk: () => door([SOLO], { filled: true }) })
    expect(await newCommand(json)).toBe(0)
    expect(JSON.parse(json.out[0]!)).toEqual({ ok: true, machineId: 'm2', agent: { id: 'a9', name: 'gpu' },
      effect: 'gpu runs, but "Solo" filled meanwhile. It is in ⌘O.' })
    const opened = () => { throw new Error('not reached') }
    expect(await newCommand(deps(['codex'], makes(), { origin: async () => null, desk: opened }))).toBe(0)
    // An agent outside Harness has no pane, so no tab of its own to be full.
    expect(await newCommand(deps(['codex'], makes(), { origin: async () => ({ ...inPane(), parentAgentId: undefined }), desk: opened }))).toBe(0)
  })

  it('checks the limits first', async () => {
    const desk = door([SOLO])
    const check = async () => { throw new AgentClientError('SPAWN_LIMIT', 'You started 20 harnesses in 10 minutes.', 'START_RATE') }
    expect(await newCommand(deps(['codex', '--tab', 'Solo'], makes(), { origin: async () => ({ ...inPane(), check }), desk: () => desk }))).toBe(5)
    expect(desk.read()).toBe(0)
    expect(desk.words).toEqual([])
  })

  it('takes a tab\'s name after --tab, and asks for it when there is none', async () => {
    expect(parseNewArgs(['codex', '--tab', ' two words '], env).tab).toBe('two words')
    for (const argv of [['--tab'], ['--tab', '--json'], ['--tab', ' ']]) {
      const d = deps(argv, makes())
      expect(await newCommand(d)).toBe(2)
      expect(d.err[0]).toBe('--tab needs a value.')
      expect(d.err.at(-1)).toContain('  --tab <name>   open it in that tab of yours, by its name or the start of its id')
    }
  })
})

describe('harness new: the account in use (#5661)', () => {
  const WORK = '/home/ada/.harness/claude-profiles/1', TEAM = '/home/ada/.harness/codex-profiles/2'
  const here = { machineId: 'm2', transport: 'local', features: ['restart-home'] }, there = { machineId: 'm1', e2ee: false }
  type Row = Record<string, unknown>
  const inUse = (claude: Row = { newAgentsHome: WORK }, codex: Row = { newAgentsHome: TEAM }) =>
    ({ engines: [{ engine: 'claude', newAgents: 'c1', ...claude }, { engine: 'codex', newAgents: 'x1', ...codex }] })
  /** A machine with accounts: [accounts] is its answer about them, null for none, and [create] its answer to the start. */
  const machine = (accounts: Row | null, over: { connected?: Row; create?: Row } = {}) => new FakeSocket((frame) =>
    frame.type === 'accounts_list' ? accounts
      : frame.type === 'dsh_list' ? { dsh: [{ id: 'owner/kit', engine: 'codex', installed: true }] }
      : frame.type === 'agent_create' ? over.create ?? { state: 'created', agent: { id: 'a1', name: 'kid' } } : null, over.connected ?? here)
  const types = (socket: FakeSocket) => socket.sent.map((frame) => frame.type)
  const created = (socket: FakeSocket) => socket.sent.find((frame) => frame.type === 'agent_create')?.payload
  const said = (d: { out: string[]; err: string[] }) => [...d.out, ...d.err].join('\n')

  it('starts on it, each engine on its own, a store harness on its engine\'s', async () => {
    for (const [agent, home] of [['claude', { claudeHome: WORK }], ['codex', { codexHome: TEAM }], ['owner/kit', { codexHome: TEAM }]] as const) {
      const socket = machine(inUse())
      const d = deps([agent, '/work/repo'], socket)
      expect(await newCommand(d)).toBe(0)
      expect(created(socket)).toMatchObject(home)
      expect(Object.keys(created(socket)!).filter((key) => key.endsWith('Home'))).toEqual(Object.keys(home))
      expect(socket.sent.find((frame) => frame.type === 'accounts_list')!.payload).toEqual({ newAgents: true, requestId: expect.any(String) })
      expect(d.out).toEqual(['Created kid on this computer in /work/repo.', 'Open it in Tim with ⌘O.'])
    }
  })

  it('starts on it from an agent\'s shell too, whatever account that agent is on, and through harness_start', async () => {
    const { origin } = agentStarting()
    const shell = { HOME: '/nonexistent/home', CLAUDE_CONFIG_DIR: '/nonexistent/shell-claude', CODEX_HOME: '/nonexistent/shell-codex' }
    for (const env of [shell, { ...shell, HARNESS_VIA_MCP: '1' }]) {
      for (const [agent, home] of [['claude', { claudeHome: WORK }], ['codex', { codexHome: TEAM }]] as const) {
        const socket = machine(inUse())
        expect(await newCommand(deps([agent, 'kid', '--', 'go'], socket, { origin: async () => origin, env }))).toBe(0)
        expect(created(socket)).toMatchObject({ startedBy: 'agent', ...home })
      }
      // System default in use: none, never the shell's.
      const socket = machine(inUse({ newAgentsHome: null }, { newAgentsHome: null }))
      expect(await newCommand(deps(['claude', 'kid', '--', 'go'], socket, { origin: async () => origin, env }))).toBe(0)
      expect(Object.keys(created(socket)!).filter((key) => key.endsWith('Home'))).toEqual([])
      expect(JSON.stringify(socket.sent)).not.toContain('/nonexistent')
    }
  })

  it('asks the machine it starts on', async () => {
    const socket = machine(inUse(), { connected: there })
    expect(await newCommand(deps(['claude', '--machine', 'mini', 'kid'], socket))).toBe(0)
    expect(socket.sent[0]!.payload.machineId).toBe('m1')
    expect(types(socket)).toEqual(['machine_select', 'accounts_list', 'agent_create'])
    expect(created(socket)).toMatchObject({ claudeHome: WORK })
  })

  it('asks nothing for an engine with no accounts, of an older Harness here, or of someone else\'s machine', async () => {
    for (const agent of ['opencode', 'terminal']) {
      const socket = machine(inUse())
      expect(await newCommand(deps([agent], socket))).toBe(0)
      expect(types(socket)).toEqual(['machine_select', 'agent_create'])
    }
    const older = machine(inUse(), { connected: { ...here, features: ['openclaw-local', 'dial-watch'] } })
    expect(await newCommand(deps(['claude'], older))).toBe(0)
    expect(types(older)).toEqual(['machine_select', 'agent_create'])
    const theirs = machine(inUse(), { connected: { ...there, machineId: 'm3' } })
    expect(await newCommand(deps(['claude', '--machine', 'theirs', 'kid'], theirs, {
      listMachines: async () => [{ machineId: 'm3', label: 'theirs', status: 'online', current: false, sharedBy: 'Kim' }],
    }))).toBe(0)
    expect(types(theirs)).toEqual(['machine_select', 'agent_create'])
  })

  it('starts on System default when the accounts are refused or do not answer, and says so but for an older Harness', async () => {
    for (const answer of [{ error: 'UNSUPPORTED', detail: WORK }, { error: 'SERVICE_UNAVAILABLE' }, null]) {
      const line = answer?.error === 'UNSUPPORTED' ? [] : ['Couldn\'t read the accounts on Mac mini, so kid starts on System default.']
      const socket = machine(answer, { connected: there })
      const d = deps(['claude', '--machine', 'mini', 'kid'], socket)
      expect(await newCommand(d)).toBe(0)
      expect(created(socket)).not.toHaveProperty('claudeHome')
      expect(d.out).toEqual(['Created kid on Mac mini.', 'Open it in Tim with ⌘O.',
        'Read it: harness show --machine mini kid · wait for it: harness wait --machine mini kid'])
      expect(d.err).toEqual(line)
      const json = deps(['claude', '--machine', 'mini', 'kid', '--json'], machine(answer, { connected: there }))
      expect(await newCommand(json)).toBe(0)
      expect(json.err).toEqual(line)
      expect(JSON.parse(json.out[0]!)).toEqual({ ok: true, machineId: 'm1', agent: { id: 'a1', name: 'kid' }, ...(line.length ? { accountUnread: true } : {}) })
    }
  })

  it('says that the accounts were not read of this computer by its name, to an agent too, and only of what starts', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'new-unread-')), down = { error: 'SERVICE_UNAVAILABLE' }
    writeFileSync(join(dataDir, 'machine-name'), 'Mac Studio\n')
    try {
      const line = 'Couldn\'t read the accounts on Mac Studio, so kid starts on System default.'
      const agents = deps(['claude', 'p', '--name', 'kid', '--', 'go'], machine(down), { dataDir, origin: async () => agentStarting().origin })
      expect([await newCommand(agents), agents.err]).toEqual([0, [line]])
      const refused = deps(['claude', 'kid'], machine(down, { create: { state: 'failed', failure: { code: 'INVALID_CWD' } } }), { dataDir })
      expect([await newCommand(refused), refused.err]).toEqual([1, ['That folder does not exist on the machine.']])
      // Its engine is being installed: it starts by itself, and nobody is told later.
      const install = { state: 'pending', held: { service: 'install', detail: 'Installing Claude Code.' } }
      for (const json of [[], ['--json']]) {
        const socket = new FakeSocket((frame) => frame.type === 'accounts_list' ? down : frame.type.startsWith('agent_create') ? install : null, here)
        let at = 0
        const d = deps(['claude', 'p', '--name', 'kid', ...json, '--', 'go'], socket, { dataDir, now: () => at, sleep: async (ms) => { at += ms }, origin: async () => agentStarting().origin })
        expect(await newCommand(d)).toBe(0)
        expect(d.err).toContain(line)
        if (json.length) expect(JSON.parse(d.out[0]!)).toMatchObject({ pending: true, accountUnread: true })
      }
      // With no account of its engine there is none to read.
      const other = deps(['opencode', 'kid'], machine(down), { dataDir })
      expect([await newCommand(other), other.err]).toEqual([0, []])
    } finally { rmSync(dataDir, { recursive: true, force: true }) }
  })

  it('starts on it while the accounts service is starting, and says nothing', async () => {
    let asks = 0, at = 0
    const socket = new FakeSocket((frame) => frame.type === 'accounts_list' ? ++asks < 4 ? { error: 'SERVICE_UNAVAILABLE' } : inUse()
      : frame.type === 'agent_create' ? { state: 'created', agent: { id: 'a1', name: 'kid' } } : null, here)
    const d = deps(['claude', 'kid'], socket, { now: () => at, sleep: async (ms) => { at += ms } })
    expect(await newCommand(d)).toBe(0)
    expect(created(socket)).toMatchObject({ claudeHome: WORK })
    expect([asks, at, d.err]).toEqual([4, 9_000, []])
  })

  it('waits 10 s for the accounts, as the Desktop does, and not as long as for a start', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const socket = machine(null)
      const code = newCommand(deps(['claude'], socket, { timeoutMs: undefined, now: () => 0 }))
      await vi.advanceTimersByTimeAsync(9_999)
      expect(types(socket)).toEqual(['machine_select', 'accounts_list'])
      await vi.advanceTimersByTimeAsync(1)
      expect(await code).toBe(0)
      expect(types(socket)).toEqual(['machine_select', 'accounts_list', 'agent_create'])
    } finally { vi.useRealTimers() }
  })

  it('says at once that the line went while it asked', async () => {
    const socket: FakeSocket = new FakeSocket((frame) => {
      if (frame.type === 'accounts_list') socket.emit('close', 1006, '')
      return null
    }, here)
    const d = deps(['claude'], socket, { timeoutMs: undefined })
    expect(await newCommand(d)).toBe(1)
    expect(d.err).toEqual(['The connection to Harness closed (1006).'])
    expect(types(socket)).toEqual(['machine_select', 'accounts_list'])
  })

  it('starts nothing when its folder is gone, never on another account', async () => {
    const gone = inUse({ missing: true, name: 'Work', number: 1 })
    const words = 'Work\'s folder is gone. Choose another account.'
    const socket = machine(gone)
    const d = deps(['claude'], socket)
    expect(await newCommand(d)).toBe(1)
    expect([d.out, d.err]).toEqual([[], [words]])
    expect(types(socket)).toEqual(['machine_select', 'accounts_list'])
    const json = deps(['claude', '--json'], machine(gone))
    expect(await newCommand(json)).toBe(1)
    expect(json.out).toEqual([JSON.stringify({ ok: false, error: words })])
    // Codex's account is there.
    expect(await newCommand(deps(['codex'], machine(gone)))).toBe(0)
  })

  it('says in words that the machine refused its folder, and never names it', async () => {
    const detail = 'claudeHome is not a Claude profile of this machine'
    for (const create of [{ error: 'INVALID_CLAUDE_HOME', detail }, { state: 'failed', failure: { code: 'INVALID_CLAUDE_HOME', detail } }]) {
      const d = deps(['claude'], machine(inUse(), { create }))
      expect(await newCommand(d)).toBe(1)
      expect(d.err).toEqual([`The machine can't start an agent on the account in use. Choose another account. (${detail})`])
    }
    const codex = deps(['codex'], machine(inUse(), { create: { error: 'INVALID_CODEX_HOME' } }))
    expect(await newCommand(codex)).toBe(1)
    expect(codex.err).toEqual(['The machine can\'t start an agent on the account in use. Choose another account.'])
  })

  it('leaves its folder out of --json, and a harness on System default as it was', async () => {
    const agent = { id: 'a1', name: 'kid', engine: 'claude', codexHome: null, claudeHome: WORK, project: { cwd: '/work/repo' } }
    const d = deps(['claude', '--json'], machine(inUse(), { create: { state: 'created', agent } }))
    expect(await newCommand(d)).toBe(0)
    expect(JSON.parse(d.out[0]!).agent).toEqual({ id: 'a1', name: 'kid', engine: 'claude', project: { cwd: '/work/repo' } })
    expect(said(d)).not.toContain(WORK)
    const own = { ...agent, engine: 'codex', codexHome: '/home/ada/.codex', claudeHome: null }
    const plain = deps(['codex', '--json'], machine(inUse({}, { newAgentsHome: null }), { create: { state: 'created', agent: own } }))
    expect(await newCommand(plain)).toBe(0)
    expect(JSON.parse(plain.out[0]!).agent).toEqual(own)
  })

  it('reads the folder\'s trust where the new agent does: in that account\'s folder', async () => {
    const c = computer()
    const work = c.folder('work', 'README.md'), account = c.folder('account')
    const trust = (home: string) => writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: { [realpathSync(work)]: { hasTrustDialogAccepted: true } } }))
    const start = async () => {
      const d = deps(['claude', work, '--name', 'kid', '--', 'go'], machine(inUse({ newAgentsHome: account })), { origin: async () => agentStarting().origin, env: c.env, home: c.home })
      expect(await newCommand(d)).toBe(0)
      expect(said(d)).not.toContain(account)
      return said(d)
    }
    trust(c.home)
    expect(await start()).toContain(`Claude Code will ask the person to trust ${work}`)
    trust(account)
    expect(await start()).not.toContain('will ask the person')
  })
})

describe('harness new --account <label> (#5661)', () => {
  type Row = Record<string, unknown>
  const PLANTED = '/home/planted/claude-profiles/1', EMAIL = 'planted@example.invalid'
  const NOW = Date.parse('2026-12-19T12:00:00Z'), RESET = Date.parse('2026-12-19T15:45:00Z')
  const here = { machineId: 'm2', transport: 'local', features: ['restart-home'] }, there = { machineId: 'm1', e2ee: false }
  const dataDir = mkdtempSync(join(tmpdir(), 'new-account-'))
  writeFileSync(join(dataDir, 'machine-name'), 'Mac Studio\n')
  const WORK = { labels: true, account: 'Work', claudeHome: PLANTED }
  /** A machine that gives a label that [answer], null for none, and Spare to whoever asks for the account in use. */
  const machine = (answer: Row | null, over: { connected?: Row; create?: Row } = {}) => new FakeSocket((frame) =>
    frame.type === 'accounts_list' ? frame.payload.newAgents ? { engines: [{ engine: 'claude', newAgents: 'c2', newAgentsHome: '/home/planted/spare' }] } : answer
      : frame.type === 'dsh_list' ? { dsh: [{ id: 'owner/kit', engine: 'codex', installed: true }, { id: 'owner/open', engine: 'opencode', installed: true }] }
      : frame.type === 'agent_create' ? over.create ?? { state: 'created', agent: { id: 'a1', name: 'kid', claudeHome: PLANTED, codexHome: PLANTED } } : null, over.connected ?? here)
  const types = (socket: FakeSocket) => socket.sent.map((frame) => frame.type)
  const created = (socket: FakeSocket) => socket.sent.find((frame) => frame.type === 'agent_create')?.payload
  /** `harness new <argv>` there: how it ended, with nothing in it that isn't a label. */
  async function run(argv: string[], socket: FakeSocket, over: Partial<NewCommandDeps> = {}) {
    const d = deps(argv, socket, { dataDir, now: () => NOW, ...over })
    const code = await newCommand(d), said = [...d.out, ...d.err].join('\n')
    expect(said).not.toMatch(/planted|@example/)
    return { code, out: d.out, err: d.err, types: types(socket) }
  }

  it('starts on that account and on no other, an agent\'s too, with a model beside it', async () => {
    // An agent's is asked as the agent's, the person's as the person's (#5904).
    for (const [over, by] of [[{}, 'tap'], [{ origin: async () => agentStarting().origin }, 'agent']] as const) {
      const socket = machine(WORK)
      expect(await run(['claude', 'kid', '--account', 'Work', '--model', 'haiku', '--', 'go'], socket, over)).toMatchObject({ code: 0, types: ['machine_select', 'accounts_list', 'agent_create'] })
      expect(socket.sent[1]!.payload).toEqual({ labels: true, engine: 'claude', start: 'Work', by, requestId: expect.any(String) })
      expect(created(socket)).toMatchObject({ claudeHome: PLANTED, model: 'haiku' })
    }
    const store = machine({ labels: true, account: 'Work', codexHome: PLANTED })
    expect(await run(['owner/kit', 'kid', '--account=Work'], store)).toMatchObject({ code: 0 })
    expect(store.sent.find((frame) => frame.type === 'accounts_list')!.payload).toMatchObject({ engine: 'codex', start: 'Work' })
    expect(created(store)).toMatchObject({ codexHome: PLANTED })
  })

  it('on System default carries no folder, with another account in use, and prints none', async () => {
    for (const json of [[], ['--json']]) {
      const socket = machine({ labels: true, account: 'System default' })
      expect(await run(['claude', 'kid', '--account', 'System default', ...json], socket)).toMatchObject({ code: 0, err: [] })
      expect(Object.keys(created(socket)!).filter((key) => key.endsWith('Home'))).toEqual([])
    }
  })

  it('with --machine is that machine\'s label', async () => {
    const socket = machine(WORK, { connected: there })
    expect(await run(['claude', '--machine', 'mini', 'kid', '--account', 'Work'], socket)).toMatchObject({ code: 0, types: ['machine_select', 'accounts_list', 'agent_create'] })
    expect(socket.sent[0]!.payload.machineId).toBe('m1')
    expect(created(socket)).toMatchObject({ claudeHome: PLANTED })
    expect((await run(['claude', '--machine', 'mini', 'kid', '--account', 'Work'], machine({ error: 'UNKNOWN_ACCOUNT' }, { connected: there }))).err)
      .toEqual(['No Claude Code account has that name on Mac mini. Run: harness accounts'])
  })

  const UNREAD = 'Couldn\'t read the accounts on Mac Studio. Try again.', UPDATE = 'Update Harness on Mac Studio to switch accounts.'
  const OWNER = 'Only Mac Studio\'s owner can choose its accounts. Leave the account out.'
  it.each<[string, Row | null, string, number, string?]>([
    ['no such label', { error: 'UNKNOWN_ACCOUNT' }, 'No Claude Code account has that name on Mac Studio. Run: harness accounts', 1],
    ['two with that label', { error: 'SAME_LABEL' }, 'Two Claude Code accounts have that name on Mac Studio. Ask the person to rename one: Settings ▸ Agents ▸ Accounts.', 5],
    ['signed out, gone, leaving, or on a key', { error: 'SIGNED_OUT', account: 'Work', detail: PLANTED }, 'Work is not signed in with a subscription on Mac Studio. Ask the person: Settings ▸ Agents ▸ Accounts.', 5],
    ['at its limit', { error: 'NO_ROOM', account: 'Work', resetsAt: RESET }, 'Work is at its limit until 3:45 pm.', 5],
    ['paused by the person', { error: 'PAUSED', account: 'Work' }, 'Work is paused. Choose another account: harness accounts', 5],
    ['a guest', { error: 'GUEST_NOT_ALLOWED', message: EMAIL }, OWNER, 5, 'NOT_YOURS'],
    ['another account on a verified machine share', { error: 'OWNER_REQUIRED' }, OWNER, 5, 'NOT_YOURS'],
    ['an account that can\'t be read', { error: 'BUSY', account: 'Work' }, UNREAD, 1],
    ['a service that is down', { error: 'SERVICE_UNAVAILABLE', message: PLANTED }, UNREAD, 1],
    ['no answer', null, UNREAD, 1, 'SERVICE_UNAVAILABLE'],
    ['an older Harness', { error: 'UNSUPPORTED' }, UPDATE, 1],
    ['part 2, which lists them all', { engines: [{ engine: 'claude', accounts: [{ email: EMAIL }], newAgentsHome: PLANTED }] }, UPDATE, 1, 'UNSUPPORTED'],
  ])('is refused with nothing started: %s', async (_, answer, line, exit, code = String(answer?.error)) => {
    for (const origin of [undefined, async () => agentStarting().origin]) {
      // A service that may only be starting is asked again.
      const asked = ['machine_select', ...Array(answer?.error === 'SERVICE_UNAVAILABLE' ? 4 : 1).fill('accounts_list')], argv = ['claude', 'kid', '--account', 'Work', '--', 'go']
      expect(await run(argv, machine(answer), { origin })).toEqual({ code: exit, out: [], err: [line], types: asked })
      const json = await run([...argv.slice(0, 2), '--json', ...argv.slice(2)], machine(answer), { origin })
      expect([json.code, json.err, json.types, JSON.parse(json.out[0]!)]).toEqual([exit, [], asked, { ok: false, error: line, code, ...(exit === 5 ? { next: [] } : {}) }])
    }
  })

  it('waits for the account to be read, not 2 s as for the one in use, and gives up after 30', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const socket = machine(null), over = run(['claude', '--account', 'Work'], socket, { timeoutMs: undefined })
      await vi.advanceTimersByTimeAsync(29_999)
      expect(types(socket)).toEqual(['machine_select', 'accounts_list'])
      await vi.advanceTimersByTimeAsync(1)
      expect(await over).toEqual({ code: 1, out: [], err: [UNREAD], types: ['machine_select', 'accounts_list'] })
    } finally { vi.useRealTimers() }
  })

  it('where the account in use is not asked for, it is refused and never left out', async () => {
    const older = { ...here, features: ['openclaw-local', 'dial-watch'] }
    expect(await run(['claude', '--account', 'Work'], machine(WORK, { connected: older }))).toEqual({ code: 1, out: [], err: [UPDATE], types: ['machine_select'] })
    const theirs = { listMachines: async () => [{ machineId: 'm3', label: 'theirs', status: 'online', current: false, sharedBy: 'Kim' }] }
    expect(await run(['claude', '--machine', 'theirs', 'kid', '--account', 'Work'], machine(WORK, { connected: { ...there, machineId: 'm3' } }), theirs))
      .toEqual({ code: 5, out: [], err: ['Only theirs\'s owner can choose its accounts. Leave the account out.'], types: ['machine_select'] })
    for (const [agent, name, asked] of [['opencode', 'OpenCode', []], ['terminal', 'Terminal', []], ['owner/open', 'OpenCode', ['dsh_list']]] as const) {
      expect(await run([agent, '--account', 'Work'], machine(WORK)))
        .toEqual({ code: 5, out: [], err: [`${name} does not run on an account Harness can switch.`], types: ['machine_select', ...asked] })
    }
    const local = mkdtempSync(join(tmpdir(), 'new-account-local-'))
    expect(await run(['openclaw', '--local', local, '--account', 'Work'], machine(WORK, { connected: { ...here, features: [...here.features, 'openclaw-local'] } })))
      .toEqual({ code: 5, out: [], err: ['OpenClaw does not run on an account Harness can switch.'], types: ['machine_select'] })
  })

  it('an email is refused before anybody is asked, and is in no word of it', async () => {
    const line = 'Use the account\'s label, never its email. Run: harness accounts'
    for (const typed of [['--account', EMAIL], [`--account=${EMAIL}`], ['--account', '@work']]) {
      const socket = machine(WORK), origin = vi.fn(async () => null)
      expect(await run(['claude', ...typed], socket, { origin })).toEqual({ code: 1, out: [], err: [line], types: [] })
      const json = await run(['claude', '--json', ...typed], socket, { origin })
      expect([json.code, JSON.parse(json.out[0]!), json.types]).toEqual([1, { ok: false, error: line, code: 'UNKNOWN_ACCOUNT' }, []])
      expect(origin).not.toHaveBeenCalled()
    }
    expect((await run(['claude', '--account', EMAIL], machine(WORK), { env: { HARNESS_VIA_MCP: '1' } })).err).toEqual(['Use the account\'s label, never its email. Run: harness_accounts'])
  })

  it('with no label is the usage, exit 2, with nothing sent', async () => {
    for (const typed of [['--account'], ['--account', ' '], ['--account='], ['--account', '--json']]) {
      const { code, err, types } = await run(['claude', ...typed], machine(WORK))
      expect([code, err[0], types]).toEqual([2, '--account needs a value.', []])
      expect(err[2]).toContain('\n  --account <a>')
    }
  })

  it('whose folder the machine then refuses is not called the one in use', async () => {
    for (const create of [{ error: 'INVALID_CLAUDE_HOME' }, { state: 'failed', failure: { code: 'INVALID_CLAUDE_HOME' } }]) {
      expect((await run(['claude', '--account', 'Work'], machine(WORK, { create }))).err).toEqual(['The machine can\'t start an agent on that account. Choose another account.'])
    }
  })

  it('whose folder is in what the machine says of a start that failed is not named, nor is the one in use', async () => {
    const detail = (folder: string) => `Command failed: tmux new-session -e CLAUDE_CONFIG_DIR=${folder}`
    for (const [typed, folder] of [[['--account', 'Work'], PLANTED], [[], '/home/planted/spare']] as const) {
      for (const create of [{ error: 'SPAWN_FAILED', detail: detail(folder) }, { state: 'failed', failure: { code: 'SPAWN_FAILED', detail: detail(folder) } }]) {
        expect((await run(['claude', ...typed], machine(WORK, { create }))).err).toEqual([`The agent could not be started. (${detail('…')})`])
      }
    }
  })

  it('stays in the command that is to be run instead', async () => {
    const exists = { state: 'failed', failure: { code: 'PROJECT_EXISTS', existingFolder: '/home/me/harnesses/kid' } }
    const argv = ['claude', 'kid', '--account', 'System default'], system = { labels: true, account: 'System default' }
    expect((await run(argv, machine(system, { create: exists }))).err[0]).toMatch(/: harness new claude ~\/harnesses\/kid --account "System default"$/)
    expect((await run(argv, machine(system, { create: exists }), { env: { HARNESS_VIA_MCP: '1' } })).err[0]).toMatch(/: harness_start \(folder: "~\/harnesses\/kid", account: "System default", …\)$/)
    const c = computer(), over = { origin: async () => agentStarting().origin, home: c.home }
    const empty = ['claude', c.folder('empty'), '--name', 'kid', '--account', 'Work', '--', 'go']
    expect((await run(empty, machine(WORK), { ...over, env: c.env })).err[0]).toContain(' harness new claude kid --name kid --account Work -- …  (')
    expect((await run(empty, machine(WORK), { ...over, env: { ...c.env, HARNESS_VIA_MCP: '1' } })).err[0]).toContain(' harness_start (project: "kid", account: "Work", …)  (')
  })
})
