/**
 * A try desk (never to main): the account's own daemon folders kept in one folder, signed in to a FakeBackend on
 * 127.0.0.1 that hears each recording as the words given, and a stand-in dial. Commands come as lines appended to
 * the file named by --commands: list | voice <row> <uploadId> <words…> | say <row> <words…> | harness <args…> | quit.
 * Everything is printed with the time in ms: the dial's messages, and the daemon's [device], [hooks] and cable: lines.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { heardClip } from '../../src/cable/__fixtures__/heardClip.js'
import { FakeBackend, type FakeMachine } from '../../e2e/harness/fakeBackend.js'
import type { DialMessage } from '../../e2e/harness/fakeDial.js'
import { startWindowsDaemon } from '../../e2e/harness/windowsDaemon.js'

const ME: FakeMachine = { machineId: 'd2'.repeat(16), computerId: 'way-desk', name: 'Desk', token: 'way-desk-token' }
const say = (line: string): void => { process.stdout.write(`${Date.now()} ${line}\n`) }
const arg = (name: string): string | undefined => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined }

function lastRows(messages: DialMessage[]): DialMessage[] {
  let rows: DialMessage[] = []
  let open: DialMessage[] | null = null
  for (const m of messages) {
    if (m.t === 'agents.begin') open = []
    else if (m.t === 'agent' && open) open.push(m)
    else if (m.t === 'agents.end' && open) { rows = open; open = null }
  }
  return rows
}

const commandsFile = arg('--commands')
if (!commandsFile) throw new Error('--commands <file> is needed')
writeFileSync(commandsFile, '')
const backend = await FakeBackend.start()
backend.addMachine(ME)
let pending = ''
const d = await startWindowsDaemon({
  port: Number(arg('--port') ?? 18600),
  own: arg('--own') ?? join(process.env.USERPROFILE ?? homedir(), '.harness-dial-check'),
  capabilities: { appFilter: 'v1', questionTier: 'v1' },
  env: { BACKEND_WS_URL: backend.wsUrl, WEB_URL: backend.httpUrl, ADAPTER_COMPUTER_ID: ME.computerId },
  onOutput: (text) => {
    pending += text
    const done = pending.split('\n')
    pending = done.pop() ?? ''
    for (const line of done) if (/\[device\]|\[hooks\]|\[observed\]|cable:|muse/i.test(line)) say(`log ${line.replace(/\r$/, '')}`)
  },
  prepare: ({ auth }) => {
    writeFileSync(join(auth, 'session.json'), JSON.stringify({ version: 1, accessToken: ME.token, autonomousEnv: 'prod',
      computerId: ME.computerId, machineId: ME.machineId, expiresAt: Date.now() + 30 * 24 * 3600_000, updatedAt: Date.now(), signInEpoch: 'desk',
    }), { mode: 0o600 })
  },
})
say(JSON.stringify({ desk: { dataDir: d.dataDir, port: d.port, root: d.root } }))
d.dial.keepGreeting()
let printed = 0
const printer = setInterval(() => {
  for (; printed < d.dial.messages.length; printed++) if (d.dial.messages[printed]!.t !== 'ping') say(`dial ${JSON.stringify(d.dial.messages[printed])}`)
}, 50)
const row = (word: string | undefined): string | null => {
  const id = lastRows(d.dial.messages)[Number(word)]?.id
  return /^[0-9]+$/.test(word ?? '') && typeof id === 'string' ? id : null
}

let read = 0
let quitting = false
const run = async (line: string): Promise<void> => {
  const words = line.trim().split(/\s+/).filter(Boolean)
  const [command, first] = words
  if (command === 'quit') {
    quitting = true
    clearInterval(printer)
    await d.close().catch((error: unknown) => say(`close: ${String(error)}`))
    await backend.close()
    say('quit')
    process.exit(0)
  }
  say(`command ${line.trim()}`)
  if (command === 'list') { say(`rows ${JSON.stringify(lastRows(d.dial.messages))}`); return }
  if (command === 'harness') {
    const r = await d.harness(words.slice(1))
    say(`harness exit ${r.code}\n${r.stdout}\n${r.stderr}`)
    return
  }
  // `vname <name> <uploadId> <words…>`: the row looked up by its name as the words go, so a list that moved in
  // between cannot send them to another agent.
  if (command === 'vname') {
    const id = lastRows(d.dial.messages).find((m) => m.engine === 'muse' && m.name === first)?.id
    if (typeof id !== 'string') { say(`no row named ${first}`); return }
    backend.speech = line.trim().replace(/^vname\s+\S+\s+\S+\s+/, '').replaceAll('<NL>', '\n')
    d.dial.send({ t: 'voice.begin', agentId: id, uploadId: words[2]!, sr: 16_000, lang: 'vi' })
    for (const frame of heardClip()) d.dial.audio(frame)
    d.dial.send({ t: 'voice.end', uploadId: words[2]! })
    return
  }
  const agentId = row(first)
  if (!agentId) { say(`no row ${first}`); return }
  if (command === 'tap') d.dial.send({ t: 'agent.open', agentId })
  else if (command === 'say') d.dial.send({ t: 'turn.send', agentId, text: line.trim().replace(/^say\s+\S+\s+/, '') })
  else if (command === 'voice') {
    const uploadId = words[2]!
    backend.speech = line.trim().replace(/^voice\s+\S+\s+\S+\s+/, '')
    d.dial.send({ t: 'voice.begin', agentId, uploadId, sr: 16_000, lang: 'vi' })
    for (const frame of heardClip()) d.dial.audio(frame)
    d.dial.send({ t: 'voice.end', uploadId })
  }
}
let chain = Promise.resolve()
setInterval(() => {
  if (quitting || !existsSync(commandsFile)) return
  const lines = readFileSync(commandsFile, 'utf8').split('\n')
  for (; read < lines.length - 1; read++) { const line = lines[read]!; chain = chain.then(() => run(line)).catch((error: unknown) => say(`error ${String(error)}`)) }
}, 100)
