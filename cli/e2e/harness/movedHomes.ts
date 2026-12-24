/**
 * Homes of Claude Code and Codex for the tests that bring a harness back in another one (restartHome.e2e.ts): made and
 * linked as a person's are, the conversation's files copied between them as the accounts service does it, and a pane's
 * next engine, or a paste on its way into a pane, held back until the test lets it go.
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { onTestFinished } from 'vitest'
import { TerminalBinaryKind } from '../../src/lib/terminalBinary.js'
import { payloadOf, type LocalClient } from './client.js'
import { IsolatedDaemon, until } from './daemon.js'

export type HomeEngine = 'claude' | 'codex'

/** A home as `agent_restart` names it, `null` the machine's default, and the folders that are in it. */
export interface Home {
  home: string | null
  /** Where its conversations' folder is. */
  files: string
  /** Where the fake engine reads `fake-account.json` and `refuse-resume` (fakeEngine.mjs). */
  settings: string
  /** Where the engine keeps which folders it trusts. */
  trust: string
}

/** The machine's default home. Claude Code's conversations are the daemon's `CLAUDE_PROJECTS_DIR` here, apart from its settings. */
export function defaultHome(d: IsolatedDaemon, engine: HomeEngine): Home {
  if (engine === 'codex') return named(engine, d.env.CODEX_HOME!, null)
  const settings = join(d.env.HOME!, '.claude')
  mkdirSync(settings, { recursive: true })
  return { home: null, files: dirname(d.engineConfig.claudeProjectsDir), settings, trust: join(d.env.HOME!, '.claude.json') }
}

const named = (engine: HomeEngine, folder: string, home: string | null = folder): Home =>
  ({ home, files: folder, settings: folder, trust: join(folder, engine === 'claude' ? '.claude.json' : 'config.toml') })

/** A home of the test's own, not linked yet, as an engine that was signed in there leaves it: with the file it keeps trust in. */
export function makeHome(d: IsolatedDaemon, engine: HomeEngine, name: string): Home {
  const folder = join(d.env.HOME!, 'homes', name)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const made = named(engine, folder)
  writeFileSync(made.trust, engine === 'claude' ? '{"numStartups":1}' : '# mine\n')
  return made
}

/** The accounts service's answer to [type]. It connects a moment after the core is up, after a restart too: until then the
 *  request is answered SERVICE_UNAVAILABLE, retryable, and asked again, for 30 s at most. */
const askAccounts = (window: LocalClient, type: string, payload: Record<string, unknown> = {}): Promise<Record<string, any>> =>
  until(`the accounts service to answer ${type}`, async () => {
    const answer = await window.request(type, payload)
    if (answer.error === 'SERVICE_UNAVAILABLE' && answer.retryable) throw new Error(`${type}: ${JSON.stringify(answer)}`)
    return answer
  }, 30_000, 100)

/** [folder] joins the list the daemon keeps, as a person links one in a window. */
export async function linkHome(window: LocalClient, engine: HomeEngine, folder: string): Promise<void> {
  const linked = await askAccounts(window, `${engine}_profile_link`, { path: folder })
  if (linked.error) throw new Error(`${engine}_profile_link: ${JSON.stringify(linked)}`)
}

/** The folders on that list, as a window reads it. */
export async function linkedHomes(window: LocalClient, engine: HomeEngine): Promise<string[]> {
  const listed = await askAccounts(window, `${engine}_profiles_list`)
  if (listed.error) throw new Error(`${engine}_profiles_list: ${JSON.stringify(listed)}`)
  return listed.profiles.map((profile: { path: string }) => profile.path)
}

/** Who is signed in there, for the fake Claude Code; an engine started from now on reads it. */
export const signIn = (at: Home, email: string): void => writeFileSync(join(at.settings, 'fake-account.json'), JSON.stringify({ email }))

/** Every resume there ends at once, until the function it returns. */
export function refuseResumes(at: Home): () => void {
  const file = join(at.settings, 'refuse-resume')
  writeFileSync(file, '')
  return () => rmSync(file)
}

/** The person's yes to [cwd] in that home, as each engine keeps it. */
export function trustFolder(engine: HomeEngine, at: Home, cwd: string): void {
  if (engine === 'codex') { appendFileSync(at.trust, `\n[projects.${JSON.stringify(cwd)}]\ntrust_level = "trusted"\n`); return }
  const saved = existsSync(at.trust) ? JSON.parse(readFileSync(at.trust, 'utf8')) : {}
  writeFileSync(at.trust, JSON.stringify({ ...saved, projects: { ...saved.projects, [cwd]: { hasTrustDialogAccepted: true } } }))
}

/** Every file below [folder]; none when it is not there. */
export const below = (folder: string): string[] => existsSync(folder)
  ? readdirSync(folder, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? below(join(folder, entry.name)) : [join(folder, entry.name)]) : []

/** The transcript of [sessionId] in that home; undefined when it holds none. */
export const transcriptOf = (engine: HomeEngine, at: Home, sessionId: string): string | undefined =>
  below(join(at.files, engine === 'claude' ? 'projects' : 'sessions')).find((file) => file.endsWith(`${sessionId}.jsonl`))

/** How many times that home's transcript of [sessionId] has the person saying [text]. */
export const timesSaid = (engine: HomeEngine, at: Home, sessionId: string, text: string): number =>
  saidIn(engine, at, sessionId).filter((each) => each === text).length

/** What the person said in that home's transcript of [sessionId], in order; nothing when it holds none. */
export function saidIn(engine: HomeEngine, at: Home, sessionId: string): string[] {
  const file = transcriptOf(engine, at, sessionId)
  if (!file) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).flatMap((record) => {
    const text = engine === 'claude'
      ? record.type === 'user' ? record.message?.content : undefined
      : record.payload?.item?.type === 'UserMessage' ? record.payload.item.content[0]?.text : undefined
    return typeof text === 'string' ? [text] : []
  })
}

const lastRecord = (file: string) => JSON.parse(readFileSync(file, 'utf8').trimEnd().split('\n').at(-1)!)

/**
 * The conversation's transcript at the same place in the other home, written beside it and renamed into it, as the accounts
 * service copies one; a copy already there is replaced. Its size as it was copied.
 */
export function copyNow(engine: HomeEngine, from: Home, to: Home, sessionId: string): number {
  const file = transcriptOf(engine, from, sessionId)!, place = join(to.files, relative(from.files, file))
  mkdirSync(dirname(place), { recursive: true })
  copyFileSync(file, `${place}.copying`)
  renameSync(`${place}.copying`, place)
  return statSync(place).size
}

/** The same, once the transcript ends with its turn: Codex writes its `task_complete` after the Stop hook that a window hears
 *  the end from. */
export async function copyConversation(engine: HomeEngine, from: Home, to: Home, sessionId: string): Promise<number> {
  await until('the transcript to end with its turn', () => {
    const last = lastRecord(transcriptOf(engine, from, sessionId)!)
    return engine === 'claude' ? last.message?.stop_reason === 'end_turn' : last.payload?.type === 'task_complete'
  }, 10_000, 20)
  return copyNow(engine, from, to, sessionId)
}

/** The pids of the engines that started on [sessionId], or went over to it, in order. */
function startsOf(d: IsolatedDaemon, sessionId: string): number[] {
  const file = join(d.root, 'engine-starts')
  return (existsSync(file) ? readFileSync(file, 'utf8') : '').split('\n').filter((line) => line.endsWith(` ${sessionId}`)).map((line) => parseInt(line, 10))
}

/** Those of them still running. */
export const enginesOf = (d: IsolatedDaemon, sessionId: string): number[] => [...new Set(startsOf(d, sessionId))].filter((pid) => IsolatedDaemon.alive(pid))

/** How many times an engine was started on [sessionId], whatever came of it: its resumes, not the start it was made in. */
export function resumesOf(d: IsolatedDaemon, sessionId: string): number {
  const file = join(d.root, 'launch-argv')
  return (existsSync(file) ? readFileSync(file, 'utf8') : '').split('\n').filter((line) => line.includes(sessionId)).length
}

/** Every engine the daemon launched, in order, with its argv (the fake's `launch-argv`). */
export function launchesOf(d: IsolatedDaemon): Array<{ engine: string; args: string[] }> {
  const file = join(d.root, 'launch-argv')
  return (existsSync(file) ? readFileSync(file, 'utf8') : '').split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

/** Ends the fake engine's `!until <name>` turn with [answer]. Written beside it and renamed: the engine reads the file the moment
 *  it is there, and one written in place can be read empty, which ends the turn without the answer. */
export function releaseTurn(d: IsolatedDaemon, name: string, answer: string): void {
  const file = join(d.root, `${name}.release`)
  writeFileSync(`${file}.writing`, answer)
  renameSync(`${file}.writing`, file)
}

/** Written once, before the daemon starts: the profile that `holdStart` holds a pane's shell in. */
export function writeStartGate(d: IsolatedDaemon): void {
  const held = join(d.root, 'held-starts')
  mkdirSync(held)
  appendFileSync(join(d.env.ZDOTDIR!, '.zshrc'), `held="${held}/\${TMUX_PANE#%}"
if [[ -n $TMUX_PANE && -e $held ]]; then : > $held.waiting; while [[ -e $held ]]; do sleep 0.02; done; fi
unset held
`)
}

/** The next engine started in [pane] waits in its shell's profile: the old one has ended and no new one runs. */
export function holdStart(d: IsolatedDaemon, pane: string): { waiting(): Promise<unknown>; release(): void } {
  const file = join(d.root, 'held-starts', pane.slice(1))
  rmSync(`${file}.waiting`, { force: true })
  writeFileSync(file, '')
  // Opened when its test ends, whatever happens in it: a tmux server started again numbers its panes from %0, and a later
  // test's pane must never find this gate shut.
  onTestFinished(() => rmSync(file, { force: true }))
  return {
    waiting: () => until('the pane\'s new shell, its engine not started yet', () => existsSync(`${file}.waiting`), 45_000, 10),
    release: () => rmSync(file, { force: true }),
  }
}

/** The next paste, a message's or the clipboard's, stops between tmux taking its text and the pane getting it. The daemon gives
 *  that step 5 s, twice: what a test does meanwhile has to fit in it. */
export async function holdPaste(d: IsolatedDaemon): Promise<{ waiting(): Promise<unknown>; release(): Promise<void> }> {
  const gate = join(d.root, 'held-paste')
  writeFileSync(gate, '')
  await d.tmux.run('set-hook', '-g', 'after-load-buffer', `run-shell ': > "${gate}.waiting"; while [ -e "${gate}" ]; do sleep 0.02; done'`)
  return {
    waiting: () => until('the paste on its way', () => existsSync(`${gate}.waiting`), 20_000, 10),
    release: async () => {
      rmSync(gate, { force: true })
      rmSync(`${gate}.waiting`, { force: true })
      await d.tmux.run('set-hook', '-gu', 'after-load-buffer')
    },
  }
}

/** A window's own terminal on the agent: the keys it types, each with word of what it has drawn by then, or the daemon would stop
 *  sending to it. */
export async function openTerminal(window: LocalClient, agentId: string): Promise<{ type(keys: string): void; paste(text: string): void; streamId: string; drawn(): string }> {
  const requestId = `open-${agentId}-${window.frames.length}`, since = window.binaries.length
  const ready = window.next((frame) => (frame.type === 'terminal_ready' || frame.type === 'terminal_error') && frame.payload?.requestId === requestId, 30_000, 'terminal_ready')
  window.send('terminal_open', { requestId, protocolVersion: 3, agentId, cols: 100, rows: 30 })
  const opened = await ready
  if (opened.type !== 'terminal_ready') throw new Error(`terminal_open: ${JSON.stringify(opened.payload)}`)
  const streamId = payloadOf(opened).streamId as string
  let seq = 0
  return {
    streamId,
    type: (keys) => {
      const shown = window.binaries.slice(since).filter((frame) => frame.streamId === streamId).at(-1)
      if (shown) window.send('terminal_ack', { streamId, lastSeq: shown.seq })
      window.sendBinary({ kind: TerminalBinaryKind.input, streamId, seq: seq++, compressed: false, bytes: Buffer.from(keys, 'utf8') })
    },
    paste: (text) => window.sendBinary({ kind: TerminalBinaryKind.paste, streamId, seq: 0, compressed: false, bytes: Buffer.from(text, 'utf8') }),
    drawn: () => window.binaries.slice(since).filter((frame) => frame.streamId === streamId && frame.kind !== TerminalBinaryKind.sync)
      .map((frame) => Buffer.from(frame.bytes).toString('utf8')).join(''),
  }
}
