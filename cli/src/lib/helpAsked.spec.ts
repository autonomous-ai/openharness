import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runChiefCommand } from '../chief/command.js'
import { WATCH_USAGE as CHIEF_WATCH_USAGE } from '../chief/watch/command.js'
import { generalHelpAsked, helpAsked, OWN_HELP } from './helpAsked.js'
import { ApiConnections } from './apiConnections.js'
import { apiCommand, apiUsage } from './apiCommand.js'
import { NEW_USAGE, newCommand, type NewCommandDeps } from './newCommand.js'
import { SERVICE_USAGE, serviceCommand, type ServiceCommandDeps } from './serviceCommand.js'
import { UNINSTALL_USAGE, uninstallCommand, type UninstallDeps } from './uninstall/command.js'
import { ACCOUNTS_USAGE, accountsCommand } from '../agentClient/accounts.js'
import { browserCommand } from '../agentClient/browser.js'
import { browserHelp } from '../agentClient/browserArgs.js'
import { CLOSE_USAGE, closeCommand, DELETE_USAGE, deleteCommand, psCommand, REPLY_USAGE, replyCommand, RESUME_USAGE, resumeCommand,
  ROUTE_USAGE, routeCommand, showCommand, TELL_USAGE, tellCommand, waitCommand, WATCH_USAGE, watchCommand, WHOAMI_USAGE, whoamiCommand,
  type ClientDeps } from '../agentClient/commands.js'
import { COMPUTER_USE_USAGE, computerUseCommand } from '../agentClient/computerUse.js'
import { ENSURE_USAGE, ensureCommand } from '../agentClient/ensure.js'
import { MCP_SERVERS_USAGE, mcpServersCommand } from '../agentClient/mcpServers.js'
import { PS_USAGE, SHOW_USAGE, WAIT_USAGE } from '../agentClient/readUsage.js'
import { SETTINGS_USAGE, settingsCommand } from '../agentClient/settings.js'
import { SWITCH_USAGE, switchCommand } from '../agentClient/switch.js'
import { DEVICE_USAGE, runDeviceCommand, type DeviceDeps } from '../deviceClaude/command.js'
import { DEVICES_USAGE, runDevicesCommand } from '../devices/client.js'
import { EYE_USAGE, runEye } from '../eye/command.js'
import { SEND_USAGE, sendCommand } from '../messages/command.js'
import { KEYS_USAGE, keysCommand } from '../messages/keysCommand.js'

const folders: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

describe('helpAsked', () => {
  it('is -h or --help at any position before --', () => {
    expect(helpAsked(['--help'])).toBe(true)
    expect(helpAsked(['-h'])).toBe(true)
    expect(helpAsked(['x', '--json', '--help'])).toBe(true)
    expect(helpAsked(['--name', '-h', '--', 'work'])).toBe(true)
    expect(helpAsked([])).toBe(false)
    expect(helpAsked(['--helpful', '-hx', 'help'])).toBe(false)
  })

  it('leaves the words after -- as text: `harness tell x -- --help` tells it the words', () => {
    expect(helpAsked(['x', '--', '--help'])).toBe(false)
    expect(helpAsked(['--', '-h'])).toBe(false)
    expect(generalHelpAsked('stop', ['--', '--help'])).toBe(false)
  })

  it('is answered with the general usage unless the command answers it itself', () => {
    expect(generalHelpAsked('stop', ['--help'])).toBe(true)
    expect(generalHelpAsked('unpair', ['--all', '-h'])).toBe(true)
    expect(generalHelpAsked('stop', [])).toBe(false)
    expect(generalHelpAsked('new', ['claude', '--help'])).toBe(false)
  })
})

/** The two whose proof is a run elsewhere. */
const ELSEWHERE: Record<string, string> = {
  // cli.ts's own case, read only by a run of the CLI.
  start: 'cliCommand.spec.ts, start --help',
  // Every word goes to the flasher untouched, and both flashers (website/src/app/flash-circle.sh, .ps1) print their usage
  // for -h or --help before they stop Harness or touch a board.
  flash: 'flash.spec.ts, passes every argument through verbatim',
}

interface Answer { code: number; said: string }
interface Proof {
  /** The words typed before the help, so it is never the first. */
  before: string[]
  after?: string[]
  usage: string
  /** Its exit code for help: send and keys print theirs as a refusal. */
  code?: number
  answer(words: string[]): Promise<Answer>
}

/** What a command says, through its out and err. */
function lines(): { out: (line: string) => void; err: (line: string) => void; said: () => string } {
  const all: string[] = []
  return { out: (line) => all.push(line), err: (line) => all.push(line), said: () => all.join('\n') }
}

/** Deps of which only [given] may be read: reaching any other is the command going on past its help. */
function only<T extends object>(given: Partial<T>): T {
  return new Proxy(given, {
    get(target, key) {
      if (key in target) return (target as Record<PropertyKey, unknown>)[key]
      throw new Error(`went on past its help: read ${String(key)}`)
    },
  }) as T
}

/** An agent verb, given a daemon it must never open. */
function verb(command: (argv: readonly string[], deps: ClientDeps) => Promise<number>, usage: string, before: string[], after?: string[]): Proof {
  return {
    before, usage, ...(after ? { after } : {}),
    answer: async (words) => {
      const io = lines()
      const code = await command(words, { pane: undefined, env: {}, out: io.out, err: io.err, open: () => { throw new Error('opened the daemon') } })
      return { code, said: io.said() }
    },
  }
}

/** console.log, for the commands that print there. */
function logged(): () => string {
  const all: string[] = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => { all.push(String(line)) })
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => { all.push(String(line)) })
  return () => all.join('\n')
}

const folder = (): string => {
  const made = mkdtempSync(join(tmpdir(), 'harness-help-asked-'))
  folders.push(made)
  return made
}

const PROVEN: Record<string, Proof> = {
  ps: verb(psCommand, PS_USAGE, ['--all']),
  show: verb(showCommand, SHOW_USAGE, ['scout']),
  wait: verb(waitCommand, WAIT_USAGE, ['scout', '--any']),
  watch: verb(watchCommand, WATCH_USAGE, ['scout']),
  close: verb(closeCommand, CLOSE_USAGE, ['scout', '--now']),
  delete: verb(deleteCommand, DELETE_USAGE, ['scout']),
  tell: verb(tellCommand, TELL_USAGE, ['scout'], ['--', 'work']),
  reply: verb(replyCommand, REPLY_USAGE, ['scout'], ['--', 'words']),
  route: verb(routeCommand, ROUTE_USAGE, ['--send'], ['--', 'words']),
  resume: verb(resumeCommand, RESUME_USAGE, ['scout']),
  whoami: verb(whoamiCommand, WHOAMI_USAGE, ['--json']),
  accounts: verb(accountsCommand, ACCOUNTS_USAGE, ['--json']),
  // Where a value goes: help is never taken for the account's label.
  switch: verb(switchCommand, SWITCH_USAGE, ['scout', '--account']),
  ensure: {
    before: ['openclaw', '--name'], usage: ENSURE_USAGE,
    answer: async (words) => {
      const io = lines()
      const code = await ensureCommand(words, { pane: undefined, env: {}, out: io.out, err: io.err,
        open: () => { throw new Error('opened the daemon') }, create: () => { throw new Error('started a harness') } })
      return { code, said: io.said() }
    },
  },
  chief: {
    before: ['watch', '--json'], usage: CHIEF_WATCH_USAGE,
    answer: async (words) => {
      const io = lines()
      const code = await runChiefCommand(words, { folder: () => { throw new Error('looked for Chief') }, out: io.out })
      return { code, said: io.said() }
    },
  },
  // Where a value goes: help is never taken for the harness's name.
  new: {
    before: ['claude', '--name'], usage: NEW_USAGE,
    answer: async (words) => {
      const io = lines()
      const code = await newCommand(only<NewCommandDeps>({ argv: words, cwd: '/', home: '/', output: io.out, error: io.err }))
      return { code, said: io.said() }
    },
  },
  settings: {
    before: ['agents-start-agents', 'on'], usage: SETTINGS_USAGE,
    answer: async (words) => {
      const io = lines()
      const code = await settingsCommand(words, { port: 1, out: io.out, err: io.err, fetch: () => { throw new Error('asked the daemon') } })
      return { code, said: io.said() }
    },
  },
  'mcp-servers': {
    before: ['remove', 'lamp'], usage: MCP_SERVERS_USAGE,
    answer: async (words) => {
      const io = lines()
      return { code: mcpServersCommand(words, { dataDir: folder(), out: io.out, err: io.err }), said: io.said() }
    },
  },
  'computer-use': {
    before: ['on'], usage: COMPUTER_USE_USAGE,
    answer: async (words) => {
      const io = lines()
      return { code: computerUseCommand(words, { dataDir: folder(), home: folder(), out: io.out, err: io.err }), said: io.said() }
    },
  },
  browser: {
    before: ['navigate', 'https://example.com'], usage: browserHelp('darwin'),
    answer: async (words) => {
      let said = ''
      const stream = new Writable({ write(chunk, _encoding, done) { said += String(chunk); done() } })
      const code = await browserCommand(words, { stdout: stream, stderr: stream, stdin: process.stdin }, { platform: 'darwin', env: {} })
      return { code, said }
    },
  },
  send: {
    before: ['scout', 'hello'], usage: SEND_USAGE, code: 2,
    answer: async (words) => {
      const io = lines()
      return { code: await sendCommand(words, { pane: undefined, out: io.out, err: io.err }), said: io.said() }
    },
  },
  keys: {
    before: ['scout', 'Enter'], usage: KEYS_USAGE, code: 2,
    answer: async (words) => {
      const io = lines()
      return { code: await keysCommand(words, { pane: undefined, out: io.out, err: io.err }), said: io.said() }
    },
  },
  service: {
    before: ['uninstall'], usage: SERVICE_USAGE,
    answer: async (words) => {
      const io = lines()
      return { code: await serviceCommand(words, only<ServiceCommandDeps>({ service: null, out: io.out, err: io.err })), said: io.said() }
    },
  },
  uninstall: {
    before: ['--yes'], usage: UNINSTALL_USAGE,
    answer: async (words) => {
      const io = lines()
      return { code: await uninstallCommand(words, only<UninstallDeps>({ out: io.out, err: io.err })), said: io.said() }
    },
  },
  eye: {
    before: ['listen', '5'], usage: EYE_USAGE,
    answer: async (words) => {
      const io = lines()
      return { code: await runEye(words, { dataDir: folder(), env: {}, out: io.out, err: io.err }), said: io.said() }
    },
  },
  api: {
    before: ['list', '--json'], usage: apiUsage,
    answer: async (words) => {
      const said = logged()
      return { code: await apiCommand(words, new ApiConnections(folder())), said: said() }
    },
  },
  hardware: {
    before: ['set', '--machine', 'm1'], usage: DEVICES_USAGE,
    answer: async (words) => {
      const said = logged()
      const code = await runDevicesCommand(words, { port: 1, machineId: () => { throw new Error('asked the daemon') }, connect: () => { throw new Error('connected') } })
      return { code, said: said() }
    },
  },
  device: {
    before: ['claude', 'disable'], usage: DEVICE_USAGE,
    answer: async (words) => {
      const io = lines()
      return { code: await runDeviceCommand(words, only<DeviceDeps>({ out: io.out, err: io.err })), said: io.said() }
    },
  },
}

/** cli.ts's dispatch: every `case '<command>':` of its `switch (cmd)`. */
const CLI = readFileSync(new URL('../cli.ts', import.meta.url), 'utf8')
const DISPATCH = CLI.slice(CLI.indexOf('\nswitch (cmd) {'))
const COMMANDS = [...DISPATCH.matchAll(/^\s*case '([^']+)':/gm)].map((match) => match[1]!)

describe('every command of cli.ts runs nothing for --help (#5974)', () => {
  it('reads the dispatch', () => {
    expect(COMMANDS).toContain('stop')
    expect(COMMANDS).toContain('new')
    expect(COMMANDS.length).toBeGreaterThan(50)
  })

  it('asks before the dispatch, and before anything a command does', () => {
    const guard = CLI.indexOf('if (generalHelpAsked(cmd, rest)) usage()')
    expect(guard).toBeGreaterThan(CLI.indexOf("if (cmd === 'version'"))
    expect(guard).toBeLessThan(CLI.indexOf('\ncommandProcessTable(cmd)'))
    expect(guard).toBeLessThan(CLI.indexOf('\nswitch (cmd) {'))
  })

  it.each(COMMANDS.filter((command) => !OWN_HELP.has(command)))('%s: the general usage, at any position before --', (command) => {
    for (const help of ['--help', '-h']) {
      expect(generalHelpAsked(command, [help])).toBe(true)
      expect(generalHelpAsked(command, ['x', '--json', help])).toBe(true)
      expect(generalHelpAsked(command, ['x', '--', help])).toBe(false)
    }
  })

  it('names only commands of the dispatch as answering help themselves', () => {
    expect([...OWN_HELP].filter((command) => !COMMANDS.includes(command))).toEqual([])
  })

  it('has every command that answers help itself proven to, here or in the spec named', () => {
    expect([...Object.keys(PROVEN), ...Object.keys(ELSEWHERE)].sort()).toEqual([...OWN_HELP].sort())
  })

  describe.each(Object.entries(PROVEN))('%s prints its own usage at a later position and runs nothing', (_command, proof) => {
    it.each(['--help', '-h'])('%s', async (help) => {
      const answer = await proof.answer([...proof.before, help, ...(proof.after ?? [])])
      expect(answer.said).toContain(proof.usage)
      expect(answer.code).toBe(proof.code ?? 0)
    })
  })
})
