/**
 * How a message without pictures is typed, by the tmux calls that touch its agent's pane (#6162): the looks, the paste
 * and the Enter, from the message to the end of its turn, on the real daemon with the stand-in engines. A message with
 * pictures looks and presses more, and none of that may reach this one: a call more, a call less, another option or
 * another order fails here.
 *
 * What is the machine's own is named, not compared: the pane (`<pane>`) and the buffer a paste goes through (`<buffer>`).
 * Before the first paste every look counts, as nothing moves on an idle pane. After it the box settles, and a look asked
 * again meanwhile counts once: how often is the machine's speed. From the first Enter on, the turn's hooks and its
 * question watcher ask tmux too, at times of their own: what they ask is `BESIDE_A_TURN`, left out from there only.
 */
import { mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'

/** Whether the agent's process is still the pane's, on the tmux server it was started on: asked before each look and each
 *  write (lib/tmux.ts `tmuxPanePid`). */
const CHECK = 'display-message -p -t <pane> #{pid}:#{start_time}|#{pane_pid}'
const LOOK = 'capture-pane -p -e -J -t <pane> -S -100'
const PASTE = 'paste-buffer -t <pane> -b <buffer> -p -d'
const ENTER = 'send-keys -t <pane> Enter'
/** The paste's text, given on stdin. */
const load = (text: string): string => `load-buffer -b <buffer> - < ${JSON.stringify(text)}`

const BESIDE_A_TURN = [
  // Every caller's check, a hook's and the question watcher's too.
  CHECK,
  // Whose pane a hook came from, and whether the engine started there has ended: one call a hook (hook/notify.mjs).
  'display-message -p -t <pane> #{pane_pid}:#{@harness_engine_exit}|#{session_name}|#{@harness_daemon}',
  // The question watcher's look, every 1.5 s (lib/questionController.ts).
  'capture-pane -p -e -J -t <pane> -S -60',
  // The size its look may ask in the same command, so a card waits for its pane drawn anew (#6247).
  'display-message -p -t <pane> #{pane_width} #{pane_height} #{alternate_on}',
]

const LINES = 'read these three\nthe first line\nthe second line\nthe third line'

/** Each message, or messages sent at once, and every call that touches the pane: the same for Claude Code and Codex. */
const CASES: Array<{ name: string; messages: string[]; calls: string[] }> = [
  {
    name: 'a short message',
    messages: ['look at the logs'],
    calls: [CHECK, LOOK, CHECK, load('look at the logs'), PASTE, CHECK, LOOK, ENTER],
  },
  {
    name: 'a message of many lines',
    messages: [LINES],
    calls: [CHECK, LOOK, CHECK, load(LINES), PASTE, CHECK, LOOK, ENTER],
  },
  {
    name: 'two messages in a row',
    messages: ['the first ask', 'the second ask'],
    calls: [
      CHECK, LOOK, CHECK, load('the first ask'), PASTE, CHECK, LOOK, ENTER,
      LOOK, load('the second ask'), PASTE, LOOK, ENTER,
    ],
  },
]

type Call = { args: string[]; text: string | null }

/**
 * Puts a tmux of the test's first on the daemon's PATH, before the daemon starts: it notes each call, one line written at
 * once, and hands it to the real one. What a call is given on stdin is kept in a file beside the notes. Returns what
 * reads the calls so far.
 */
function noteTmuxCalls(d: IsolatedDaemon): () => Call[] {
  const folder = join(d.root, 'tmux-calls'), log = join(folder, 'log')
  mkdirSync(folder, { mode: 0o700 })
  writeFileSync(log, '')
  writeFileSync(join(d.binDir, 'tmux'), `#!/bin/sh
real='${readlinkSync(join(d.root, 'tools', 'tmux'))}' text=
for last do :; done
if [ "$last" = - ]; then
  text='${folder}/text.'$$
  cat > "$text"
fi
call=$(printf '%s\\037' "$text" "$@" | tr '\\n' ' ')
printf '%s\\n' "$call" >> '${log}'
if [ -n "$text" ]; then exec "$real" "$@" < "$text"; fi
exec "$real" "$@"
`, { mode: 0o755 })
  return () => readFileSync(log, 'utf8').split('\n').slice(0, -1).map((line) => {
    const [text, ...args] = line.split('\x1f').slice(0, -1)
    return { args, text: text ? readFileSync(text, 'utf8') : null }
  })
}

/** The commands of [calls] that touch [pane], or the buffer a message is pasted from, in their order and by the names above.
 *  Looks asked in the same moment share one call (lib/tmuxCapture.ts), so a call is read command by command. */
function touching(pane: string, calls: Call[]): string[] {
  const own = new RegExp(`${pane}(?!\\d)`, 'g')
  return calls.flatMap(({ args, text }) => args.join(' ').split(' ; ')
    .map((command) => `${command}${text === null ? '' : ` < ${JSON.stringify(text)}`}`
      .replace(own, '<pane>').replace(/machinemsg-\d+-\d+/, '<buffer>'))
    .filter((line) => /<pane>|<buffer>/.test(line)))
}

/** [touched] as it is compared: with what settles counted once, and without what comes beside a turn. */
function compared(touched: string[]): string[] {
  const lines: string[] = []
  for (const line of touched) {
    if (lines.includes(ENTER) && BESIDE_A_TURN.includes(line)) continue
    // The check that comes with a look asked again.
    if (line === LOOK && lines.includes(PASTE) && lines.at(-1) === CHECK && lines.at(-2) === LOOK) lines.pop()
    if (line === lines.at(-1) && (line === CHECK || (line === LOOK && lines.includes(PASTE)))) continue
    lines.push(line)
  }
  return lines
}

describe.each(['claude', 'codex'] as const)('%s: the tmux calls of a message without pictures', (engine) => {
  let d: IsolatedDaemon, c: LocalClient, agent: { id: string; tmuxPane: string }, calls: () => Call[]

  /** Sends [messages] at once and waits for as many turns to end. */
  const turns = async (messages: string[]): Promise<void> => {
    const since = c.frames.length
    for (const content of messages) c.send('message', { agentId: agent.id, content })
    await until('each turn to end', () =>
      c.frames.slice(since).filter((frame) => frame.type === 'turn_ended' && frame.agentId === agent.id).length >= messages.length, 60_000, 50)
  }

  beforeAll(async () => {
    d = await IsolatedDaemon.create()
    calls = noteTmuxCalls(d)
    await d.start()
    c = await LocalClient.connect(d)
    const cwd = join(d.projectsDir, engine)
    mkdirSync(cwd, { recursive: true })
    const created = await c.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    agent = await until('the agent to bind its conversation', async () =>
      (await c.request('agents_list', {})).agents.find((one: any) => one.id === created.agent.id && one.sessionId), 60_000, 100)
    // An agent's first turn comes with the reads of one that starts.
    await turns(['hello'])
  })
  afterAll(async () => {
    c?.close()
    await d?.close()
  })

  // The question watcher reads on for 10 s after a turn: a message is sent once nothing has touched the pane for longer
  // than it waits between two reads.
  beforeEach(async () => {
    let seen = -1, since = 0
    await until('nothing to touch the pane', () => {
      const now = touching(agent.tmuxPane, calls()).length
      if (now !== seen) { seen = now; since = performance.now() }
      return performance.now() - since > 2_500
    }, 60_000, 100)
  })

  it.each(CASES)('$name', async ({ messages, calls: expected }) => {
    const before = calls().length
    const touched = (): string[] => touching(agent.tmuxPane, calls().slice(before))
    onTestFailed(() => { console.log(`---- every call that touched the pane\n${touched().join('\n')}\n---- daemon log\n${d.log().split('\n').slice(-60).join('\n')}`) })
    await turns(messages)
    expect(compared(touched())).toEqual(expected)
  })
})
