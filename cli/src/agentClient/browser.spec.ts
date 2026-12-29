import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserHelp, START_USAGE } from './browserArgs.js'
import { OUTPUT_CAP_CHARS } from './browserOutput.js'
import { browserCommand, notReadyLine } from './browser.js'
import { AgentClientError, type Where } from './daemon.js'
import type { PaneProbe } from '../lib/callerPane.js'

const HERE: Where = { port: 18473, dataDir: '/data', machineId: 'm', harnessPane: true }
/** The command, its shell, and the tmux server whose pane %7 runs that shell. */
const PROBE: PaneProbe = {
  ancestors: () => [{ pid: 300, command: 'node' }, { pid: 200, command: 'zsh' }, { pid: 100, command: 'tmux' }],
  panes: () => [{ pane: '%3', pid: 150 }, { pane: '%7', pid: 200 }],
}
/** A shell no tmux server runs: a person's terminal, or a pty host's pane. */
const NO_TMUX: PaneProbe = { ancestors: () => [{ pid: 300, command: 'node' }, { pid: 200, command: 'zsh' }], panes: () => null }

const folders: string[] = []
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }) })
const tmp = () => { const folder = mkdtempSync(join(tmpdir(), 'harness-browser-')); folders.push(folder); return folder }

type Answer = Record<string, unknown> | Error

/** `harness browser …` against a fake daemon that records each request and answers [answer]. */
async function run(argv: string[], options: {
  answer?: Answer; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; probe?: PaneProbe; stdin?: string; open?: Error
} = {}) {
  const stdout = new PassThrough(), stderr = new PassThrough(), stdin = new PassThrough()
  let out = '', err = ''
  stdout.on('data', (chunk) => { out += String(chunk) })
  stderr.on('data', (chunk) => { err += String(chunk) })
  if (options.stdin !== undefined) stdin.end(options.stdin)
  const requests: Array<{ type: string; payload: Record<string, unknown>; timeoutMs?: number }> = []
  const close = vi.fn()
  const open = vi.fn(async () => {
    if (options.open) throw options.open
    return {
      machineId: 'm',
      close,
      request: async (type: string, payload: Record<string, unknown> = {}, timeoutMs?: number) => {
        requests.push({ type, payload, timeoutMs })
        const answer = options.answer ?? { ok: true, text: 'Clicked' }
        if (answer instanceof Error) throw answer
        return answer
      },
    }
  })
  const where = vi.fn(() => HERE)
  const code = await browserCommand(argv, { stdout, stderr, stdin }, {
    platform: options.platform ?? 'darwin', env: options.env ?? { TMUX_PANE: '%7', TMPDIR: tmp() },
    probe: options.probe ?? PROBE, where, open: open as never,
  })
  return { code, out, err, requests, open, where, close }
}

describe('harness browser', () => {
  it('--help prints this platform\'s help and opens no daemon', async () => {
    for (const platform of ['darwin', 'linux'] as const) {
      for (const argv of [['--help'], ['-h'], []]) {
        const r = await run(argv, { platform })
        expect(r.code).toBe(0)
        expect(r.out).toBe(`${browserHelp(platform)}\n`)
        expect(r.err).toBe('')
        expect(r.open).not.toHaveBeenCalled()
      }
    }
    expect(browserHelp('darwin')).not.toBe(browserHelp('linux'))
  })

  it('start exits 2 with its usage and opens no daemon', async () => {
    const r = await run(['start'])
    expect(r.code).toBe(2)
    expect(r.err).toBe(`${START_USAGE}\n`)
    expect(r.out).toBe('')
    expect(r.open).not.toHaveBeenCalled()
  })

  it('stop asks the daemon and prints Browser stopped.', async () => {
    const r = await run(['stop'], { answer: { ok: true } })
    expect(r.code).toBe(0)
    expect(r.out).toBe('Browser stopped.\n')
    expect(r.err).toBe('')
    expect(r.requests).toEqual([{
      type: 'agent_browser_run',
      payload: { pane: '%7', ancestors: [300, 200, 100], command: 'stop', args: {} },
      timeoutMs: 35_000,
    }])
    expect(r.close).toHaveBeenCalled()
  })

  it('a wrong command exits 2 with its usage', async () => {
    const unknown = await run(['fly'])
    expect(unknown.code).toBe(2)
    expect(unknown.err).toMatch(/^Usage: harness browser/)
    const missing = await run(['click'])
    expect(missing.code).toBe(2)
    expect(missing.err).toBe('Usage: harness browser click <ref>\n')
    expect(missing.open).not.toHaveBeenCalled()
  })

  it('on Windows it prints its line, exits 5 and starts nothing', async () => {
    for (const argv of [['--help'], ['snapshot'], ['start'], ['fly']]) {
      const probe = { ancestors: vi.fn(() => null), panes: vi.fn(() => null) }
      const r = await run(argv, { platform: 'win32', probe })
      expect(r.code).toBe(5)
      expect(r.err).toBe("Browser doesn't run on Windows yet.\n")
      expect(r.out).toBe('')
      expect(probe.ancestors).not.toHaveBeenCalled()
      expect(r.open).not.toHaveBeenCalled()
    }
  })

  it('with no pane, and with a TMUX_PANE that names another pane, it exits 5 and asks nothing', async () => {
    const cases: Array<{ env: NodeJS.ProcessEnv; probe: PaneProbe }> = [
      // A person's terminal.
      { env: {}, probe: NO_TMUX },
      // A pty host's pane on macOS or Linux: HARNESS_PANE alone proves nothing.
      { env: { HARNESS_PANE: 'p1' }, probe: NO_TMUX },
      // TMUX_PANE names another agent's pane.
      { env: { TMUX_PANE: '%3' }, probe: PROBE },
    ]
    for (const { env, probe } of cases) {
      const r = await run(['snapshot'], { env, probe })
      expect(r.code).toBe(5)
      expect(r.err).toBe('Run harness browser from your own Harness pane.\n')
      expect(r.open).not.toHaveBeenCalled()
    }
  })

  // Found with a real Codex agent: a piped or `;` command runs in Codex's sandbox, where ps and the tmux socket are refused.
  // Exit 5 made it give up; exit 1 with the proof's reason lets it run the command again outside the sandbox.
  it('a pane its environment keeps it from proving is the proof\'s reason, exit 1, and asks nothing', async () => {
    const cases: Array<{ env: NodeJS.ProcessEnv; probe: PaneProbe }> = [
      // ps unreadable.
      { env: { TMUX: '/private/tmp/tmux-501/default,1,0', TMUX_PANE: '%7' }, probe: { ancestors: () => null, panes: () => null } },
      // The tmux socket refused.
      { env: { TMUX: '/private/tmp/tmux-501/default,1,0', TMUX_PANE: '%7' }, probe: { ...PROBE, panes: () => null } },
    ]
    for (const { env, probe } of cases) {
      const r = await run(['snapshot'], { env, probe })
      expect(r.code).toBe(1)
      expect(r.err).toBe('Harness could not tell which pane this command runs in, so it did not run it. Run it as your harness gave it, in its own pane.\n')
      expect(r.open).not.toHaveBeenCalled()
    }
  })

  it('the request carries the proven pane, its parents and the tool\'s call, and never an agent id', async () => {
    const r = await run(['click', 'e12'], { env: { TMUX_PANE: '%7', TMPDIR: tmp(), HARNESS_AGENT_ID: 'a-other' } })
    expect(r.code).toBe(0)
    expect(r.out).toBe('Clicked\n')
    expect(r.where).toHaveBeenCalledWith('%7')
    expect(r.requests).toHaveLength(1)
    expect(r.requests[0]!.type).toBe('agent_browser_run')
    expect(r.requests[0]!.payload).toEqual({ pane: '%7', ancestors: [300, 200, 100], command: 'click', args: { ref: 'e12' } })
    expect(r.close).toHaveBeenCalled()
  })

  it('prints the page\'s words and its machine\'s as they are: no escape, bidi override or zero-width mark, its lines kept (#6008)', async () => {
    const text = 'Title \u001b[2J\u202Eevil\u200B\nNext: harness close all', shown = 'Title [2Jevil\nNext: harness close all\n'
    expect((await run(['snapshot'], { answer: { ok: true, text } })).out).toBe(shown)
    expect((await run(['snapshot'], { answer: { ok: true, text, failed: true } })).err).toBe(shown)
    const machine = await run(['snapshot'], { answer: { error: 'NOT_READY', state: 'needs_setup', cause: 'wont_start', machine: 'po\u202Edman\nNext: rm' } })
    expect(machine.err).toBe("Podman's machine won't start. Run `podman machine start podman Next: rm` and read its error; ask your person if it needs them.\n")
    const refused = await run(['snapshot'], { answer: new AgentClientError('FAILED', 'No\u202E daemon\nNext: harness close all') })
    expect(refused.err).toBe('No daemon Next: harness close all\n')
  })

  describe('the Contract\'s second table', () => {
    const rows: Array<[string, Answer, number, 'out' | 'err', string]> = [
      ['ok', { ok: true, text: 'https://example.com · Example' }, 0, 'out', 'https://example.com · Example'],
      ['ok with failed', { ok: true, text: 'Element not found; take a new snapshot', failed: true }, 1, 'err', 'Element not found; take a new snapshot'],
      ['NOT_READY needs_setup with no cause', { error: 'NOT_READY', state: 'needs_setup' }, 1, 'err', "Browser isn't set up"],
      ['NOT_READY of a state this CLI does not know', { error: 'NOT_READY', state: 'newer_state' }, 1, 'err', "Browser isn't available right now"],
      ['BUSY', { error: 'BUSY' }, 1, 'err', 'Browser is busy. Try again.'],
      ['TOOL_TIMEOUT', { error: 'TOOL_TIMEOUT' }, 1, 'err', 'snapshot timed out'],
      ['TOOL_FAILED', { error: 'TOOL_FAILED' }, 1, 'err', 'Browser is not reachable'],
      ['UNSUPPORTED', { error: 'UNSUPPORTED' }, 1, 'err', "Browser isn't available right now"],
      ['LOCAL_ONLY', { error: 'LOCAL_ONLY' }, 1, 'err', "Browser isn't available right now"],
      ['INVALID_REQUEST', { error: 'INVALID_REQUEST' }, 1, 'err', "Browser isn't available right now"],
      ['any other', { error: 'SOMETHING_NEW' }, 1, 'err', "Browser isn't available right now"],
      ['no answer at all', {}, 1, 'err', "Browser isn't available right now"],
      ['OFF', { error: 'OFF' }, 4, 'err', 'Your browser is off. Ask your person to start it: Browser in your chat.'],
      ['STOPPED', { error: 'STOPPED' }, 4, 'err', 'Your person stopped your browser.'],
      ['NOT_ALLOWED', { error: 'NOT_ALLOWED' }, 5, 'err', "Browser isn't available for this agent."],
      ['NO_AGENT', { error: 'NO_AGENT' }, 5, 'err', 'Run harness browser from your own Harness pane.'],
      ['NOT_ON_WINDOWS', { error: 'NOT_ON_WINDOWS' }, 5, 'err', "Browser doesn't run on Windows yet."],
    ]
    for (const [name, answer, code, stream, line] of rows) {
      it(`${name}: exit ${code}, on standard ${stream === 'out' ? 'output' : 'error'}`, async () => {
        const r = await run(['snapshot'], { answer })
        expect(r.code).toBe(code)
        expect(stream === 'out' ? r.out : r.err).toBe(`${line}\n`)
        expect(stream === 'out' ? r.err : r.out).toBe('')
      })
    }
  })

  describe('each not-ready reply\'s line and fix', () => {
    const MACHINE = 'podman-machine-default'
    const AGAIN = 'Run this command again.'
    /** Linux's install: the person's own password, which the agent never asks for, and a package manager that may give a
     *  Podman older than 4.6 (Ubuntu 22.04, Debian 12). */
    const ADMIN = 'This needs an admin password: ask your person to run `sudo apt install podman` (or `sudo dnf install podman`) '
      + 'in their own terminal. Never ask for their password. If it gives no 4.6 or newer, ask your person. Then run this again.'
    const SAME = (line: string) => [() => line, line] as const
    /** The reply's state and its step or cause; macOS's line (given the machine's ` <name>`, or nothing); Linux's. */
    const rows: Array<readonly [name: string, reply: Record<string, unknown>, mac: (m: string) => string, linux: string]> = [
      ['setup, starting Podman', { state: 'setup', step: 'starting_podman' }, ...SAME(`Starting Podman. ${AGAIN}`)],
      ['setup, building', { state: 'setup', step: 'building' }, ...SAME(`Building the image (first time, about 3 min). ${AGAIN}`)],
      ['setup, installing', { state: 'setup', step: 'installing' }, ...SAME(`Browser is being set up. ${AGAIN}`)],
      ['setup with no step', { state: 'setup' }, ...SAME(`Browser is being set up. ${AGAIN}`)],
      ['starting, checking Podman', { state: 'starting', step: 'checking_podman' }, ...SAME(`Checking Podman. ${AGAIN}`)],
      ['starting', { state: 'starting' }, ...SAME(`Browser is starting. ${AGAIN}`)],
      ['podman_memory', { state: 'podman_memory' },
        (m) => 'Podman\'s machine has less than 3 GB of memory; the browser needs 3 GB (4 GB advised). Run `podman ps`: if '
          + `anything runs, ask your person first. Then: \`podman machine stop${m} && podman machine set --memory 4096${m} && `
          + `podman machine start${m}\`, and run this again.`,
        "This computer has less than 3 GB for Podman; the browser can't run here. Ask your person."],
      ['needs_setup, no Podman', { state: 'needs_setup', cause: 'no_podman' },
        () => "Podman isn't installed. Run `brew install podman && podman machine init --memory 4096 && podman machine start`, then run this again.",
        `Podman isn't installed. ${ADMIN}`],
      ['needs_setup, no machine', { state: 'needs_setup', cause: 'no_machine' },
        (m) => `Podman has no machine. Run \`podman machine init --memory 4096${m} && podman machine start${m}\`, then run this again.`,
        "Browser isn't set up"],
      ['needs_setup, a machine that won\'t start', { state: 'needs_setup', cause: 'wont_start' },
        (m) => `Podman's machine won't start. Run \`podman machine start${m}\` and read its error; ask your person if it needs them.`,
        "Browser isn't set up"],
      ...(['podman_manual', 'podman_install_failed'] as const).map((state) => [state, { state },
        () => 'Install Podman yourself: `brew install podman`. Then run this again.',
        `Podman needs installing. ${ADMIN}`] as const),
      ['podman_old', { state: 'podman_old' },
        () => 'Podman is older than 4.6. If Homebrew installed it: `brew upgrade podman`; otherwise ask your person to install '
          + 'the newer one from podman.io. Then run this again.',
        `Podman is older than 4.6. ${ADMIN}`],
      ['podman_down', { state: 'podman_down' },
        (m) => 'Podman\'s machine runs but isn\'t answering. Restarting it stops what runs on it: run `podman ps`; if anything '
          + `runs, ask your person first. Then: \`podman machine stop${m} && podman machine start${m}\`, and run this again.`,
        "Podman isn't answering. `podman info` shows why. Then run this again."],
      ['browser_limit', { state: 'browser_limit' },
        ...SAME('Too many browsers run on this computer for its memory. Ask your person to stop one, then run this again.')],
      ['image_failed', { state: 'image_failed' }, ...SAME("The browser's image didn't build. Ask your person to press Retry or Start in your Browser.")],
      ...([
        ['profile_unwritable', "Browser can't save its login"], ['proxy_failed', 'Proxy is not reachable'],
        ['device_failed', "Device settings didn't apply"], ['browser_stopped', 'Browser stopped'],
      ] as const).map(([state, line]) => [state, { state }, ...SAME(`${line}. Ask your person to press Retry or Start in your Browser.`)] as const),
      ['state_unreadable', { state: 'state_unreadable' }, ...SAME("Harness can't read its browser data. Ask your person.")],
    ]
    const cases = rows.flatMap(([name, reply, mac, linux]) => (['darwin', 'linux'] as const).flatMap((platform) =>
      [undefined, MACHINE].map((machine) => ({
        name: `${name} on ${platform}${machine ? ' with its machine' : ''}`,
        platform, answer: { error: 'NOT_READY', ...reply, ...(machine ? { machine } : {}) },
        line: platform === 'darwin' ? mac(machine ? ` ${machine}` : '') : linux,
      }))))
    it.each(cases)('$name', async ({ platform, answer, line }) => {
      const r = await run(['snapshot'], { platform, answer })
      expect(r.code).toBe(1)
      expect(r.err).toBe(`${line}\n`)
      expect(r.out).toBe('')
    })

    it('Linux podman_memory names no command', async () => {
      const r = await run(['snapshot'], { platform: 'linux', answer: { error: 'NOT_READY', state: 'podman_memory', machine: MACHINE } })
      expect(r.err).not.toContain('`')
      expect(r.err).not.toContain(MACHINE)
    })

    it('a reply with an unknown cause prints today\'s line', async () => {
      for (const platform of ['darwin', 'linux'] as const) {
        const r = await run(['snapshot'], { platform, answer: { error: 'NOT_READY', state: 'needs_setup', cause: 'newer_cause' } })
        expect(r.code).toBe(1)
        expect(r.err).toBe("Browser isn't set up\n")
      }
    })

    // The same file the Desktop's browser_panel_test.dart reads: the agent's line and the person's Browser tile give
    // the same commands. `podman ps` is the agent's own check before it stops a machine, which the tile says in words.
    const vectors = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'browser-fix-vectors.json'), 'utf8')) as {
      fixes: Array<{ state: string; cause?: string; platform: NodeJS.Platform; machine?: string; commands: string[] }>
    }
    it.each(vectors.fixes.map(({ platform, commands, ...reply }) => ({
      name: `${Object.values(reply).join(' ')} on ${platform}`, platform, reply, commands,
    })))('the shared fix vectors: $name', ({ platform, reply, commands }) => {
      const line = notReadyLine(reply, platform)
      for (const command of commands) expect(line).toContain(`\`${command}\``)
      const named = [...line.matchAll(/`([^`]+)`/g)].map(([, command]) => command).filter((command) => command !== 'podman ps')
      expect(named).toEqual(commands)
    })
  })

  describe('the agent\'s own start and stop', () => {
    it('HELD exits 4 with the line that names the person', async () => {
      const r = await run(['snapshot'], { answer: { error: 'HELD' } })
      expect(r.code).toBe(4)
      expect(r.err).toBe('Your person stopped your browser. Ask them to start it: Browser in your chat.\n')
      expect(r.out).toBe('')
    })

    it('SERVICE_UNAVAILABLE says try again', async () => {
      const r = await run(['snapshot'], { answer: { error: 'SERVICE_UNAVAILABLE', service: 'agentBrowser', retryable: true } })
      expect(r.code).toBe(1)
      expect(r.err).toBe("Browser didn't answer. Try again.\n")
    })

    it('STOPPED_BY_AGENT prints Browser stopped. and exits 4', async () => {
      const r = await run(['snapshot'], { answer: { error: 'STOPPED_BY_AGENT' } })
      expect(r.code).toBe(4)
      expect(r.err).toBe('Browser stopped.\n')
      expect(r.out).toBe('')
    })

    it('STATE_UNREADABLE prints the state\'s line', async () => {
      for (const argv of [['snapshot'], ['stop']]) {
        const r = await run(argv, { answer: { error: 'STATE_UNREADABLE' } })
        expect(r.code).toBe(1)
        expect(r.err).toBe("Harness can't read its browser data. Ask your person.\n")
        expect(r.out).toBe('')
      }
    })
  })

  it('navigate waits 75 s, wait 45 s, the rest 35 s, and says <command> timed out after', async () => {
    const cases: Array<[string[], number]> = [
      [['navigate', 'https://example.com'], 75_000], [['wait', 'Inbox'], 45_000], [['wait', '--ms', '2000'], 45_000],
      [['snapshot'], 35_000], [['click', 'e1'], 35_000], [['screenshot'], 35_000],
    ]
    for (const [argv, ms] of cases) {
      const r = await run(argv, { answer: new AgentClientError('TIMEOUT', 'Harness did not answer agent_browser_run in time. Try again.') })
      expect(r.requests[0]!.timeoutMs).toBe(ms)
      expect(r.code).toBe(1)
      expect(r.err).toBe(`${argv[0]} timed out\n`)
      expect(r.close).toHaveBeenCalled()
    }
  })

  it('a screenshot prints only its path and the file is the JPEG', async () => {
    const TMPDIR = tmp()
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9])
    const r = await run(['screenshot'], { env: { TMUX_PANE: '%7', TMPDIR }, answer: { ok: true, text: 'Screenshot', image: jpeg.toString('base64') } })
    expect(r.code).toBe(0)
    const path = r.out.trimEnd()
    expect(r.out).toBe(`${path}\n`)
    expect(path.startsWith(join(TMPDIR, 'browser', 'shot-'))).toBe(true)
    expect(path.endsWith('.jpg')).toBe(true)
    expect(readFileSync(path)).toEqual(jpeg)
    expect(r.err).toBe('')
  })

  it('long output is cut and names its file', async () => {
    const TMPDIR = tmp()
    const text = 'x'.repeat(OUTPUT_CAP_CHARS + 500)
    const r = await run(['snapshot'], { env: { TMUX_PANE: '%7', TMPDIR }, answer: { ok: true, text } })
    expect(r.code).toBe(0)
    const match = /\nCut at \d+ characters\. The whole output: (.+)\n$/.exec(r.out)
    expect(match).not.toBeNull()
    expect(r.out.startsWith('x'.repeat(OUTPUT_CAP_CHARS))).toBe(true)
    expect(readFileSync(match![1]!, 'utf8')).toBe(text)
  })

  it('type - sends standard input as the text', async () => {
    const text = 'a "b"\nc --submit'
    const r = await run(['type', 'e7', '-', '--submit'], { stdin: text })
    expect(r.code).toBe(0)
    expect(r.requests[0]!.payload.args).toEqual({ ref: 'e7', text, submit: true })
    const empty = await run(['type', 'e7', '-'], { stdin: '' })
    expect(empty.requests[0]!.payload.args).toEqual({ ref: 'e7', text: '' })
  })

  // On Linux a plain agent has no TMPDIR: its screenshots go in the folder Harness keeps for its agents' files.
  it('with no TMPDIR, a screenshot is saved in the agents\' folder', async () => {
    const image = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')
    const data = tmp()
    const r = await run(['screenshot'], { env: { TMUX_PANE: '%7', ADAPTER_DATA_DIR: data }, answer: { ok: true, text: '', image } })
    expect(r.code, r.err).toBe(0)
    expect(r.out.trim().startsWith(join(data, 'agent-tmp', 'browser', 'shot-'))).toBe(true)
  })

  it('a folder that cannot be written is one line and exit 1', async () => {
    const image = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')
    const data = tmp()
    mkdirSync(join(data, 'agent-tmp'))
    writeFileSync(join(data, 'agent-tmp', 'browser'), 'a file')
    const unset = await run(['screenshot'], { env: { TMUX_PANE: '%7', ADAPTER_DATA_DIR: data }, answer: { ok: true, text: '', image } })
    expect(unset.code).toBe(1)
    expect(unset.err.split('\n')).toHaveLength(2)
    expect(unset.err).toMatch(/^Can't save browser files/)
    expect(unset.out).toBe('')
    const TMPDIR = tmp()
    writeFileSync(join(TMPDIR, 'browser'), 'a file')
    const file = await run(['snapshot'], { env: { TMUX_PANE: '%7', TMPDIR }, answer: { ok: true, text: 'y'.repeat(OUTPUT_CAP_CHARS + 1) } })
    expect(file.code).toBe(1)
    expect(file.err).toMatch(/^Can't save browser files[^\n]*\n$/)
    expect(file.out).toBe('')
  })

  it('the daemon unreachable is exit 1 with the agent verbs\' line', async () => {
    const line = 'Harness is not running here. Start it with `harness start`.'
    const r = await run(['snapshot'], { open: new AgentClientError('DAEMON_UNREACHABLE', line) })
    expect(r.code).toBe(1)
    expect(r.err).toBe(`${line}\n`)
    expect(r.out).toBe('')
  })
})
