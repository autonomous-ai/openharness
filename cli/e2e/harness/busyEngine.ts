/**
 * An agent that takes no words while it works, for the stories of what Harness holds for it: a stand-in for Command Code, whose
 * turns the test begins and ends. Claude Code and Codex take what is typed into a running turn, so nothing is held for them.
 * It notes each line it was sent (`lines`), and draws what Harness reads of the real one: its prompt, and `esc to cancel`
 * while it works.
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { commandcodeProjectSlug } from '../../src/engines/commandcode/contract.js'
import type { LocalClient } from './client.js'
import { until, type IsolatedDaemon } from './daemon.js'

const message = (role: 'user' | 'assistant', text: string): string => `${JSON.stringify({
  type: 'message', id: randomUUID(), message: { role, content: [{ type: 'text', text }], meta: { source: role === 'user' ? 'user' : 'model' } },
})}\n`

export class BusyEngine {
  private readonly sessionId = randomUUID()
  private readonly screen: string
  private readonly sent: string
  private readonly pid: string
  private readonly cwd: string
  private readonly transcript: string
  id = ''
  private pane = ''

  /** Before [daemon] first starts: it finds the engine as it does. [name]: its folder, and so what it is called. */
  constructor(private readonly daemon: IsolatedDaemon, private readonly name: string) {
    const at = (file: string) => join(daemon.root, `${name}.${file}`)
    this.screen = at('screen'); this.sent = at('sent'); this.pid = at('pid')
    this.cwd = join(daemon.projectsDir, name)
    const home = join(daemon.env.HOME!, 'commandcode-home'), program = join(daemon.root, 'bin', 'commandcode')
    Object.assign(daemon.env, { COMMANDCODE_PATH: program, COMMANDCODE_HOME: home })
    this.transcript = join(home, 'projects', commandcodeProjectSlug(this.cwd), `${this.sessionId}.jsonl`)
    for (const dir of [this.cwd, dirname(this.transcript)]) mkdirSync(dir, { recursive: true })
    writeFileSync(this.transcript, message('user', 'Old prompt') + message('assistant', 'Old answer'))
    writeFileSync(this.screen, 'idle')
    writeFileSync(program, `#!${process.execPath}
if (process.argv.includes('--version') || process.argv.includes('--help')) { console.log('1.0.0 --force'); process.exit(0) }
if (!process.stdin.isTTY) process.exit(0)
const fs = require('node:fs')
fs.writeFileSync(${JSON.stringify(this.pid)}, String(process.pid))
process.stdin.setRawMode(true)
// What is pasted is one message, its line breaks in it.
process.stdout.write('\\x1b[?2004h')
let line = '', was = '', isPasted = false
const draw = () => {
  const screen = fs.readFileSync(${JSON.stringify(this.screen)}, 'utf8')
  if (screen + line === was) return
  was = screen + line
  process.stdout.write('\\x1b[H' + ('Old answer\\r\\n› ' + line + '\\r\\n' + (screen === 'busy' ? 'esc to cancel' : '? for shortcuts')).replaceAll('\\r\\n', '\\x1b[K\\r\\n') + '\\x1b[K\\x1b[J')
}
process.stdin.on('data', (keys) => {
  for (const ch of keys.toString('utf8').split(/(\\x1b\\[20[01]~)/).flatMap((part) => part.startsWith('\\x1b[20') ? [part] : [...part])) {
    if (ch.length > 5) { isPasted = ch.endsWith('200~'); continue }
    if (ch !== '\\r' || isPasted) { line += /[\\r\\n]/.test(ch) ? ' ' : ch; continue }
    if (line.trim()) fs.appendFileSync(${JSON.stringify(this.sent)}, JSON.stringify(line) + '\\n')
    line = ''
  }
  draw()
})
setInterval(draw, 50)
`, { mode: 0o755 })
  }

  /** Each line it was sent, in order. */
  get lines(): string[] {
    return existsSync(this.sent) ? readFileSync(this.sent, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string) : []
  }

  /** In a pane, on its conversation. */
  async open(window: LocalClient): Promise<void> {
    const made = await window.request('agent_create', { engine: 'commandcode', cwd: this.cwd, bypassPermission: true, name: this.name }, 60_000)
    if (made.error) throw new Error(`${this.name}: ${JSON.stringify(made)}`)
    this.id = String(made.agent.id)
    this.pane = String(made.agent.terminal?.runtimes?.[0]?.paneId ?? made.agent.tmuxPane)
    await this.draws('? for shortcuts')
    await this.hook('session-start', 'SessionStart')
    await until('its conversation attached', () => this.daemon.log().includes('attached · engine=commandcode') || null, 30_000, 50)
    await this.daemon.noAttachLeft('of its start')
  }
  /** It works until `rests`. */
  async works(window: LocalClient): Promise<void> {
    const turn = window.next((frame) => frame.type === 'turn_started' && frame.agentId === this.id, 15_000, 'its turn')
    writeFileSync(this.screen, 'busy')
    appendFileSync(this.transcript, message('user', 'Work on it'))
    await turn
    await this.draws('esc to cancel')
  }
  async rests(words = 'Done'): Promise<void> {
    writeFileSync(this.screen, 'idle')
    await this.draws('? for shortcuts')
    appendFileSync(this.transcript, message('assistant', words))
    await this.hook('turn-stop', 'Stop')
  }

  private async draws(words: string): Promise<void> {
    await until(`${this.name} to draw "${words}"`, async () => (await this.daemon.capture(this.pane)).includes(words) || null, 20_000, 25)
  }
  private async hook(route: string, hookEvent: string): Promise<void> {
    const { status } = await fetch(`http://127.0.0.1:${this.daemon.port}/api/hook/${route}`, {
      method: 'POST', signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/json', 'x-harness-hook-token': this.daemon.hookCredential() },
      body: JSON.stringify({ engine: 'commandcode', sessionId: this.sessionId, cwd: this.cwd, tmuxPane: this.pane, transcriptPath: this.transcript, callerPid: Number(readFileSync(this.pid, 'utf8')), hookEvent }),
    })
    if (status !== 200) throw new Error(`${hookEvent}: ${status}`)
  }
}
