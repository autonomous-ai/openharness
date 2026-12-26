/**
 * The switch of an agent between two accounts on Windows, end to end (docs/plans/2026-12-18-account-switch-plan.md, task
 * 2.21), for Claude Code and for Codex. The daemon, its profile and the fake engines are those of accountsWindows.e2e.ts,
 * where an account is added, signed in and removed. The accounts service runs in the core's process there, so a copy that
 * holds the thread holds every agent's terminal.
 * - at a limit, one tap: the same agent and conversation on the next account, told to go on once, with no console window; the
 *   old account's files are as they were, but the conversation, which is one file under every account (#5844, #5900);
 * - the same at Claude Code's limit menu of usage credits, closed by its first row and never by a later one (#6018);
 * - the same while the old engine's transcript is held open by a program that lets nobody rename or remove it;
 * - Claude Code's agent in a folder with spaces and Vietnamese letters, where the conversation's path is longer than Windows'
 *   old 260;
 * - the core, with the service in it, is killed while a switch waits: the next one goes on with it;
 * - Codex on System default, restarted: the resumed conversation it names by `\\?\` and its long path is taken at once (#6111);
 * - while a Codex conversation of 100 MB switches, another agent's typing is answered at once;
 * - an agent's own commands, in its pane and in a plain console: the accounts, a switch of another agent and of itself to an
 *   account whose label has a space, and a wait that ends at a limit, with no console window.
 * Windows only: the Linux and macOS e2e runs find this file and skip it.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { TerminalBinaryKind } from '../src/lib/terminalBinary.js'
import { runPowershellAsync } from '../src/lib/windows/powershell.js'
import type { LocalClient } from './harness/client.js'
import { consoleWindowsDuring } from './harness/consoleWindows.js'
import { until } from './harness/daemon.js'
import { startWindowsAccounts, type WindowsAccounts } from './harness/windowsAccounts.js'
import { PROFILE_NAME, type WindowsDaemon } from './harness/windowsDaemon.js'

type Json = Record<string, any>
type Engine = 'claude' | 'codex'
type Account = { id: string; home: string }
const ENGINES = ['claude', 'codex'] as const
const MESSAGE = 'Continue where you left off. Use the same models as before, subagents too.'
const MB = 1024 * 1024
/** A conversation's path on Windows was never longer than this, before programs could ask for more. */
const OLD_MAX_PATH = 260
/** What a key waits at most to show while a conversation switches: a person sees no wait. */
const AT_ONCE_MS = 1_000

/** Whom a fake engine's folder is signed in as. */
const SIGNED_IN: Record<Engine, (name: string) => Json> = {
  claude: (name) => ({ email: `${name}@example.invalid`, orgId: `org-${name}`, orgName: `Organization of ${name}`, subscriptionType: 'max' }),
  codex: (name) => ({ accountId: `account-${name}`, rateLimits: {} }),
}

/** Every file in [folder], by its place there, with what it holds. A process's own record comes and goes with it. */
const filesIn = (folder: string): Record<string, string> => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
  .filter((path) => !/^sessions\\\d+\.json$/.test(relative(folder, path))).sort()
  .map((path) => [relative(folder, path), createHash('sha256').update(readFileSync(path)).digest('hex')]))

/** [x] and [y] are one file, by whichever links. */
const sameFile = (x: string, y: string): boolean => {
  const [one, other] = [x, y].map((path) => statSync(path, { bigint: true }))
  return one.dev === other.dev && one.ino === other.ino
}

describe.runIf(process.platform === 'win32')('a switch between accounts on Windows', () => {
  let a: WindowsAccounts
  let d: WindowsDaemon
  let client: LocalClient
  /** The account each engine's agents switch to, added by a sign-in as a person adds one. */
  const accounts = {} as Record<Engine, Record<'made', Account>>

  const answered = async (type: string, payload: Json): Promise<Json> => {
    const answer = await client.request(type, payload, 90_000)
    expect(answer.error, `${type}: ${JSON.stringify(answer)}`).toBeUndefined()
    return answer
  }
  const listed = async (engine: Engine): Promise<string[]> =>
    (await answered('accounts_list', {})).engines.find((each: Json) => each.engine === engine).accounts.map(({ id }: Json) => id)
  const row = async (agentId: string): Promise<Json | undefined> =>
    (await answered('agents_list', { includeStopped: true })).agents.find((agent: Json) => agent.id === agentId)

  beforeAll(async () => {
    a = await startWindowsAccounts((engine) => SIGNED_IN[engine]('ada'), { agents: true })
    ;({ d, client } = a)
    for (const engine of ENGINES) {
      const signedIn = async (how: Json, name: string): Promise<Account> => {
        const { account } = await answered('accounts_add', { engine, ...how })
        writeFileSync(join(account.home, 'fake-account.json'), JSON.stringify(SIGNED_IN[engine](name)))
        await answered('accounts_list', { refresh: account.id })
        return account
      }
      accounts[engine] = { made: await signedIn({ creationId: randomUUID() }, 'grace') }
    }
  })
  afterAll(() => a?.close())
  const showLog = (): void => onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-250).join('\n')}`) })

  /** An agent on System default, in a folder of its own, with a turn behind it. */
  async function agentOf(engine: Engine, name: string, cwd = join(d.root, 'work', name)): Promise<Json> {
    mkdirSync(cwd, { recursive: true })
    const { agent } = await answered('agent_create', { engine, cwd, bypassPermission: true })
    const created = await until(`${name} to be active`, async () => {
      const there = await row(agent.id)
      return there?.sessionId && there.status === 'active' && there
    }, 60_000, 200)
    await client.turn(agent.id, 'hello')
    return { id: agent.id, sessionId: created.sessionId, cwd }
  }
  const transcriptOf = (engine: Engine, home: string, { sessionId, cwd }: Json): string => engine === 'claude'
    ? join(home, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${sessionId}.jsonl`)
    : join(home, 'sessions', '2026', '10', '03', `rollout-2026-10-03T00-00-00-${sessionId}.jsonl`)
  const defaultHome = (engine: Engine): string => join(a.profile, `.${engine}`)
  const toldIn = (transcript: string): number => readFileSync(transcript, 'utf8').split('\n')
    .filter((line) => line.includes(MESSAGE) && /"type":"user"|"UserMessage"/.test(line)).length

  /** [asked]: the switch, which ends well. The daemon's log says so, and a fake's is over at once. */
  async function ends(engine: Engine, { id, sessionId }: Json, asked: () => Promise<unknown>): Promise<void> {
    // Its end lines only, as accountSwitch.e2e.ts counts them: a core that started again shows the wait at once and logs its
    // `waits` line ~300 ms later, after [before] was counted (#5932).
    const said = (): string[] => d.log().match(/\[accounts\] \w+ switch · (?:tap|agent|auto) · (?:done|went_back|refused|server_refused|no_account)\b.*/g) ?? []
    const before = said().length
    await asked()
    await until('the switch to end', () => said().length > before, 120_000, 100)
    expect(said().slice(before)).toEqual([`[accounts] ${engine} switch · tap · done`])
    const there = await row(id)
    expect(there).toMatchObject({ id, sessionId, status: 'active' })
    // It says more only of one that came there and may not have been told to go on.
    expect(there!.accountState?.why).toBeUndefined()
  }

  /** The agent of [name] meets its limit and is offered [account]; a tap moves it there. [during]: makes the
   *  tap, with what goes on from before it until the agent has moved. [menu]: the form of Claude Code's limit menu
   *  (fakeEngine.mjs `!limit`). */
  async function switched(engine: Engine, name: string, account: Account, { cwd, before, during = (tap) => tap(), menu = 'upgrade' }:
    { cwd?: string; before?: (agent: Json, transcript: string) => void | Promise<void>; during?: (tap: () => Promise<void>, transcript: string) => Promise<void>; menu?: string } = {}) {
    const home = defaultHome(engine)
    // System default, the first, has no place in it.
    await answered('accounts_update', { engine, action: 'order', ids: [account.id, ...(await listed(engine)).slice(1).filter((id) => id !== account.id)] })

    const agent = await agentOf(engine, name, cwd), from = transcriptOf(engine, home, agent), there = transcriptOf(engine, account.home, agent)
    expect(existsSync(from)).toBe(true)
    await before?.(agent, from)
    client.send('message', { agentId: agent.id, content: `!limit weekly ${menu}` })
    const choice: Json = await until('the choice', async () =>
      (await answered('accounts_choices', {})).choices.find(({ agentId, state }: Json) => agentId === agent.id && state.show === 'choice'), 60_000, 200)
    expect([choice.from, choice.state.to]).toEqual(['System default', account.id])

    const old = filesIn(home), logged = d.log().length
    await during(() => ends(engine, agent, () => answered('accounts_switch', { agentId: agent.id, stop: choice.state.stop, action: 'switch', to: choice.state.to })), from)

    // How long the new engine was waited for. Claude Code says its conversation itself as it starts, and is told after that.
    const log = d.log().slice(logged), [back, told] = [/^(.{23}) \[restart\] .* home · start/m, /^(.{23}) \[msg\] .* recv/m].map((line) => Date.parse(line.exec(log)![1]))
    console.log(`[accounts] ${engine} · told to go on ${told - back} ms after its restart`)
    if (engine === 'claude') expect(log).toMatch(/SessionStart · engine=claude[^]* recv · engine=claude/)
    await until('the message in the conversation', () => toldIn(there) > 0, 30_000, 100)
    // Codex says its conversation only at its first turn, from a hook that is a process of its own: the stand-in has written
    // the message by then. The restart attached before that, so the attach waited for is the one after the hook: a short turn
    // that ends as the hook attaches can go untold (#6086; the daemon's part is #6088).
    if (engine === 'codex') await until('the hook to attach the new engine', () => /SessionStart · engine=codex[^]*attached · engine=codex/.test(d.log().slice(logged)), 30_000, 100)
    // It goes on there, and the message came once. The conversation is one file under every account (#5844, #5900).
    await client.turn(agent.id, 'and now?')
    const ours = relative(home, from)
    expect(sameFile(there, from)).toBe(true)
    expect(toldIn(there)).toBe(1)
    expect(readFileSync(there, 'utf8')).toContain('and now?')
    const others = (files: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(files).filter(([path]) => path !== ours))
    expect(others(filesIn(home))).toEqual(others(old))
    return { agent, there }
  }

  it.each(ENGINES)('%s at its limit, one tap: the same agent and conversation on the next account, told to go on once, the old files as they were, and no console window', async (engine) => {
    showLog()
    expect(accounts[engine].made.home).toContain(PROFILE_NAME)
    // What Claude Code keeps beside a conversation goes with it.
    const beside = ({ sessionId, cwd }: Json, home: string): string[] => engine === 'codex' ? [] : [
      join(home, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), sessionId, 'tool-results', 'kết quả 1.txt'),
      join(home, 'tasks', sessionId, '1.json'), join(home, 'file-history', sessionId, '0123456789abcdef@v1'),
    ]
    expect(await consoleWindowsDuring(a.dir, async () => {
      const { agent } = await switched(engine, `tap-${engine}`, accounts[engine].made, { before: (agent) => {
        for (const path of beside(agent, defaultHome(engine))) {
          mkdirSync(dirname(path), { recursive: true })
          writeFileSync(path, `{"what":${JSON.stringify(path.split(sep).at(-1))}}`)
        }
      } })
      const [ours, theirs] = [defaultHome(engine), accounts[engine].made.home].map((home) => beside(agent, home).map((path) => readFileSync(path, 'utf8')))
      expect(theirs).toEqual(ours)
    })).toBe('')
  })

  // #6111: real Codex names a resumed rollout `\\?\C:\…` on Windows (windowsSession.mjs). The switch cases above do not
  // show it: there the hook maps a rollout named through the account's `sessions` junction back to the account's spelling,
  // which drops the prefix. System default has no link, so its restart is where the daemon meets the prefixed path.
  it('codex on System default, restarted: the resumed conversation Codex names by \\?\ and its long path is taken at once', async () => {
    showLog()
    const agent = await agentOf('codex', 'restart-codex'), logged = d.log().length
    expect((await client.request('agent_restart', { agentId: agent.id }, 90_000)).error).toBeUndefined()
    // Codex names its conversation at its first prompt after a resume. The turn is waited for after the hook, so a hold
    // fails on the line that names it.
    const turned = client.turn(agent.id, 'and now?')
    turned.catch(() => {}) // Its failure is the test's below, once the hook was seen.
    await until('the resumed conversation to be taken', () => /\[hooks\] \S+ SessionStart · engine=codex/.test(d.log().slice(logged)), 30_000, 100)
    expect(d.log().slice(logged)).not.toMatch(/SessionStart held · /)
    await turned
    const there = await row(agent.id)
    expect(there).toMatchObject({ id: agent.id, sessionId: agent.sessionId, status: 'active' })
    expect(there!.identityHold).toBeUndefined()
    const asked = readFileSync(transcriptOf('codex', defaultHome('codex'), agent), 'utf8').split('\n')
      .filter((line) => line.includes('"UserMessage"') && line.includes('and now?'))
    expect(asked).toHaveLength(1)
  })

  // #6018: Claude Code 2.1.357's menu for an account out of usage credits, whose third row Harness did not know: the switch
  // could not close it and was refused. Its third row spends money, and is never picked.
  it('claude at its limit with the menu of usage credits: the same, the menu closed by its first row and never by a later one', async () => {
    showLog()
    const picks = join(d.root, 'limit-menu-picks')
    rmSync(picks, { force: true })
    await switched('claude', 'credits-claude', accounts.claude.made, { menu: 'funds' })
    expect(readFileSync(picks, 'utf8')).toBe('1\n')
  })

  it.each(ENGINES)('%s, its transcript still held open by a program that lets nobody rename or remove it: the same', async (engine) => {
    showLog()
    const held = join(a.dir, 'held'), letGo = join(a.dir, 'let-go')
    for (const file of [held, letGo]) rmSync(file, { force: true })
    const isHeld = (transcript: string): void => expect(() => renameSync(transcript, `${transcript}.away`)).toThrow(/EBUSY|EPERM|EACCES/)
    await switched(engine, `held-${engine}`, accounts[engine].made, { during: async (tap, transcript) => {
      // Node opens a file so that others may remove it. A program of C's library, or of .NET as here, does not.
      const holder = runPowershellAsync(`$file = [IO.File]::Open($env:HELD, 'Open', 'ReadWrite', 'ReadWrite')
[IO.File]::WriteAllText($env:READY, '')
while (-not (Test-Path -LiteralPath $env:LET_GO)) { Start-Sleep -Milliseconds 100 }
$file.Close()`, { HELD: transcript, READY: held, LET_GO: letGo }, 170_000)
      try {
        await Promise.race([until('the transcript to be held', () => existsSync(held), 60_000), holder.then(({ stderr }) => { throw new Error(`It was not held: ${stderr}`) })])
        isHeld(transcript)
        await tap()
        isHeld(transcript)
      } finally { writeFileSync(letGo, '') }
      expect(await holder).toMatchObject({ status: 0, stderr: '' })
    } })
  })

  it('claude, its agent in a folder with spaces and Vietnamese letters, where the path of the conversation is over 260 characters: the same', async () => {
    showLog()
    // Under Windows' old 260 itself, as a program's folder must be.
    const cwd = join(d.root, 'work', 'Tài khoản thứ hai của Ada', 'một thư mục có tên rất dài '.repeat(3).trim())
    expect(cwd.length).toBeLessThan(OLD_MAX_PATH)
    const { there } = await switched('claude', 'long-claude', accounts.claude.made, { cwd })
    expect(there.length).toBeGreaterThan(OLD_MAX_PATH)
  })

  it('claude, an agent started on an added account: it is on its conversation there, which is System default\'s one file, and its turns are read', async () => {
    showLog()
    const { home } = accounts.claude.made, cwd = join(d.root, 'work', 'started-there')
    mkdirSync(cwd, { recursive: true })
    const { agent } = await answered('agent_create', { engine: 'claude', cwd, bypassPermission: true, claudeHome: home })
    const created = await until('it to be active there', async () => {
      const there = await row(agent.id)
      return there?.sessionId && there.status === 'active' && there
    }, 60_000, 200)
    expect(created.claudeHome).toBe(home)
    await client.turn(agent.id, 'hello there')
    const there = transcriptOf('claude', home, { sessionId: created.sessionId, cwd })
    expect(readFileSync(there, 'utf8')).toContain('hello there')
    // The history link is the only one followed: the core read it through the account's folder (#5844).
    expect(sameFile(there, transcriptOf('claude', defaultHome('claude'), { sessionId: created.sessionId, cwd }))).toBe(true)
    expect(d.log()).not.toMatch(/reparse point/)
  })

  it.each(ENGINES)("%s at work, its next account picked by name: the core is killed while that waits, and once it is back the switch goes on at the turn's end", async (engine) => {
    showLog()
    const account = accounts[engine].made, name = `killed-${engine}`, agent = await agentOf(engine, name)
    const there = transcriptOf(engine, account.home, agent), release = join(d.root, `${name}.release`)
    const started = client.next((frame) => frame.type === 'turn_started' && frame.agentId === agent.id, 60_000, 'the turn')
    client.send('message', { agentId: agent.id, content: `!until ${name}` })
    await started
    await answered('accounts_switch', { agentId: agent.id, to: account.id })
    const isWaiting = async (): Promise<boolean> => (await row(agent.id))?.accountState?.show === 'waiting'
    await until('the switch to wait', isWaiting, 30_000, 100)

    const cores = (): number[] => [...d.log().matchAll(/core ready \(pid (\d+)\)/g)].map(([, pid]) => Number(pid))
    const before = cores()
    process.kill(before.at(-1)!)
    await until('the next core', () => cores().length > before.length, 60_000)
    client = await a.reconnect()
    await until('the switch to wait again', isWaiting, 30_000, 100)
    // Its agent is at work yet: nothing told it to go on there.
    expect(existsSync(there) && toldIn(there)).toBeFalsy()
    await ends(engine, agent, async () => { writeFileSync(release, '') })
    await client.turn(agent.id, 'and now?')
    // It stood at no limit: nothing was cut off, and it is told nothing.
    expect([readFileSync(there, 'utf8').includes('and now?'), toldIn(there)]).toEqual([true, 0])
  })

  // No conversation is copied: it is one file under every account (#5844, #5900). What a switch still does with a long one,
  // in the core's own process here, holds no other agent's keys.
  it("codex, a conversation of 100 MB: another agent's typing is answered at once while it switches", async () => {
    showLog()
    const engine = 'codex', other = await agentOf('claude', `typing-${engine}`)
    const requestId = randomUUID()
    const ready = client.next((frame) => frame.type === 'terminal_ready' && frame.payload?.requestId === requestId, 30_000, 'terminal_ready')
    client.send('terminal_open', { requestId, protocolVersion: 3, agentId: other.id, cols: 100, rows: 30 })
    const streamId = (await ready).payload!.streamId as string
    // As a window does: a stream whose window says nothing for 30 s is closed, and a switch under load takes longer.
    const alive = setInterval(() => client.send('terminal_alive', { streamId }), 5_000)
    // Every frame it drew a window acknowledges 16 ms later: a stream whose window does not is paused.
    let acked = -1
    const acks = setInterval(() => {
      const last = client.binaries.findLast((frame) => frame.streamId === streamId)
      if (last && last.seq > acked) client.send('terminal_ack', { streamId, lastSeq: acked = last.seq })
    }, 16)
    onTestFinished(() => { clearInterval(alive); clearInterval(acks) })
    const echoes: number[] = []
    let seq = 0
    const type = async (): Promise<void> => {
      // A letter, then its removal: the box never fills. Each shows what the one before it cannot, the letter itself or the
      // empty box's example, so a second frame of the key before is never taken for this one's echo.
      const [key, echo] = seq % 2 ? ['\x7f', 'lint'] : ['Q', 'Q']
      let shown = ''
      const echoed = client.waitForBinary((frame) => frame.streamId === streamId && frame.kind === TerminalBinaryKind.output && (shown += Buffer.from(frame.bytes).toString()).includes(echo), 30_000, 'a key to show', client.binaries.length)
      const at = performance.now()
      client.sendBinary({ kind: TerminalBinaryKind.input, streamId, seq: seq++, compressed: false, bytes: Buffer.from(key) })
      await echoed
      echoes.push(performance.now() - at)
    }
    let large = ''
    await switched(engine, `large-${engine}`, accounts[engine].made, {
      before: async (_, transcript) => {
        large = transcript
        // In lines of a tool's usual result, as a long conversation is.
        const line = `${JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_0', output: 'x'.repeat(16_000) } })}\n`
        const file = await open(transcript, 'a')
        const lines = line.repeat(64)
        for (let written = 0; written < 100 * MB; written += lines.length) await file.write(lines)
        await file.close()
      },
      during: async (tap) => {
        let under = true
        const moved = tap().finally(() => { under = false })
        moved.catch(() => {}) // Its failure is the test's below, once the typing has ended.
        while (under) await type()
        await moved
      },
    })
    const sorted = echoes.sort((x, y) => x - y), slowest = sorted.at(-1)!, size = statSync(large).size / MB
    console.log(`[accounts] ${engine} · ${size.toFixed(1)} MB switched · ${echoes.length} keys meanwhile · median ${sorted[sorted.length >> 1].toFixed(1)} ms · the slowest ${Math.round(slowest)} ms`)
    expect(size).toBeGreaterThanOrEqual(100)
    expect(echoes.length).toBeGreaterThan(10)
    expect(slowest).toBeLessThan(AT_ONCE_MS)
  })

  /** `harness <args>` as the shell of [pane] runs it, none for a plain console: what it ended with and printed. */
  const harness = async (pane: string | null, ...args: string[]): Promise<{ code: number | null; out: string; err: string }> => {
    // It is started with this very env before it returns, so the variable is set on it and taken off after.
    if (pane) d.env.HARNESS_PANE = pane
    const ran = d.harness(args)
    delete d.env.HARNESS_PANE
    const { code, stdout, stderr } = await ran
    expect(`${stdout}${stderr}`).not.toMatch(/example\.invalid|Organization of|org-(?:ada|grace|linus)/)
    return { code, out: stdout.trim(), err: stderr.trim() }
  }
  /** An agent of Claude Code called [name], on System default, and its pane as its shell is told it. */
  async function called(name: string): Promise<Json> {
    const agent = await agentOf('claude', name)
    await answered('agent_update', { agentId: agent.id, name })
    const { terminal } = (await row(agent.id))!, { instance, paneId } = terminal.runtimes.find(({ backend }: Json) => backend === 'ptyhost')
    return { ...agent, name, pane: `${instance}:${paneId}` }
  }
  /** Until the function it returns is called, [agent] is in a turn. */
  async function atWork({ id, name }: Json): Promise<() => void> {
    const started = client.next((frame) => frame.type === 'turn_started' && frame.agentId === id, 60_000, 'the turn')
    client.send('message', { agentId: id, content: `!until ${name}` })
    await started
    return () => writeFileSync(join(d.root, `${name}.release`), 'the whole answer')
  }

  it("the agents' commands, in a pane and in a plain console: the accounts, a switch to one whose label has a space, and no console window", async () => {
    showLog()
    const { id: to, home } = accounts.claude.made
    await answered('accounts_update', { engine: 'claude', action: 'rename', id: to, name: 'Công ty 2' })
    const lead = await called('lead'), reviewer = await called('reviewer'), there = transcriptOf('claude', home, reviewer)
    expect(await consoleWindowsDuring(a.dir, async () => {
      const inPane = await harness(lead.pane, 'accounts'), inConsole = await harness(null, 'accounts')
      expect([inPane.code, inPane.err, inConsole.code, inConsole.err]).toEqual([0, '', 0, ''])
      expect(inPane.out).toMatch(/\n {4}System default [^]*\n {6}you, [^]*\n {4}Công ty 2 /)
      expect(inConsole.out).toMatch(/\n {4}Công ty 2 /)
      expect(inConsole.out).not.toMatch(/\byou\b/)

      expect(await harness(lead.pane, 'switch', 'reviewer', '--account', 'Công ty 2')).toEqual({ code: 0, out: 'reviewer is on Công ty 2 now, same conversation.', err: '' })
      expect(await row(reviewer.id)).toMatchObject({ id: reviewer.id, sessionId: reviewer.sessionId, status: 'active', claudeHome: home })
      // It stood at no limit, so it is told nothing.
      expect(toldIn(there)).toBe(0)
      expect(await harness(null, 'switch', '--account', 'Công ty 2')).toMatchObject({ code: 2, out: '', err: expect.stringMatching(/^You are not in a Harness pane\./) })
    })).toBe('')
  })

  it('an agent that switches itself in its pane: it moves once its turn has ended, and is told once to go on', async () => {
    showLog()
    const { id: to, home } = accounts.claude.made
    await answered('accounts_update', { engine: 'claude', action: 'rename', id: to, name: 'Công ty 2' })
    const agent = await called('itself'), there = transcriptOf('claude', home, agent), release = await atWork(agent)
    expect(await consoleWindowsDuring(a.dir, async () => {
      expect(await harness(agent.pane, 'switch', '--account', 'Công ty 2')).toEqual({
        code: 0, out: 'Switches to Công ty 2 when this turn ends, in the same conversation. Then you are told to go on.', err: '' })
      expect(existsSync(there) && toldIn(there)).toBeFalsy()
      release()
      await until('the message in the conversation', () => existsSync(there) && toldIn(there) === 1, 120_000, 100)
    })).toBe('')
    expect(await row(agent.id)).toMatchObject({ id: agent.id, sessionId: agent.sessionId, status: 'active', claudeHome: home })
    expect(readFileSync(there, 'utf8')).toContain('the whole answer')
  })

  it("harness wait ends as the agent stops at its limit, with the service in the core's process", async () => {
    showLog()
    const lead = await called('waits'), agent = await called('stops')
    client.send('message', { agentId: agent.id, content: '!hold' })
    await until('its turn', () => readFileSync(transcriptOf('claude', defaultHome('claude'), agent), 'utf8').includes('!hold'), 30_000, 50)
    expect(await consoleWindowsDuring(a.dir, async () => {
      const waiting = harness(lead.pane, 'wait', 'stops', '--timeout', '50s')
      client.send('message', { agentId: agent.id, content: '!limit five_hour' })
      // Whole, so that an end that isn't the one expected shows what `wait` said (#6241).
      expect(await waiting).toEqual({ code: 3, out: expect.stringMatching(/^stops: needs the person · at its 5-hour limit on System default, resets \S[^]*\nNext: harness switch stops --account /), err: '' })
    })).toBe('')
  })
})
