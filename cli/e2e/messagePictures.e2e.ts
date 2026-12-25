/**
 * A message with pictures from the owner's phone (#6162), on the real daemon: each file is put down over the phone's own
 * encrypted connection through the relay, then one message names them, and the stand-in agent is given them as pictures, one
 * by one, by the computer's clipboard and Ctrl+V. What the phone is told of each message and what the agent was given are
 * both asserted, whatever comes in between: a question, somebody else's copy, another agent, a stop of Harness.
 *
 * The clipboard is an `xclip` of the test's own (harness/fakeClipboard.ts), so a picture's bytes are a word, and the stand-ins
 * take, draw and send pictures as Claude Code 2.1.358 and Codex 0.180.0 were recorded to (`pasteImage` in
 * harness/fakeEngine.mjs). Nothing waits for a time: a picture is held back by a file, until what the test wants has come.
 *
 * Linux alone, where the daemon calls `xclip`. On a Mac it would write the person's own clipboard: that one's proof is
 * pictureClipboardMac.e2e.ts.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import type { WebSocket } from 'ws'
import { b64e, newIdentity, type Identity } from '../src/lib/e2ee/core.js'
import type { RelaySessionCrypto } from '../src/lib/e2ee/relayClient.js'
import { TerminalBinaryKind } from '../src/lib/terminalBinary.js'
import { runServiceProcess } from '../src/services/process.js'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon, until, type DaemonOptions } from './harness/daemon.js'
import { FakeBackend, type FakeMachine } from './harness/fakeBackend.js'
import { FakeClipboard, X11 } from './harness/fakeClipboard.js'
import { assertLocalOnly, remoteSettings, signIn, writeE2ee } from './harness/fleet.js'
import { RelayPhone, type PhoneFrame } from './harness/relayPhone.js'

type Engine = 'claude' | 'codex'
type Agent = { id: string; pane: string; name: string }
/** One line of what the stand-ins noted of pictures (harness/fakeEngine.mjs `notePicture`). */
type Note = { agent: string; pressed?: true; dropped?: true; empty?: true; took?: string; mark?: number; sent?: string; pictures?: string[] }

const ENGINES = ['claude', 'codex'] as const
const ME: FakeMachine = { machineId: 'c6'.repeat(16), computerId: 'e2e-computer-0000-0000-0000000000c6', name: 'studio', token: 'e2e-token-pictures' }
const PERMISSION = (engine: Engine) => `${engine === 'claude' ? 'Claude Code' : 'Codex'} is asking for permission. Answer it first, in the app or in its terminal, then send the message again.`
const LEFT = { state: 'refused', message: 'The picture may still be in the agent\'s prompt. Check before adding it again.', picture: 'left' }
const COPIED = { state: 'refused', message: 'Something else was copied on the computer just then. Send it again.', picture: 'copied' }
const WAITS = { state: 'waiting' }, SENT = { state: 'sent' }
/** With the question's id where the daemon has asked it by then: the message can meet it on the screen a second before. */
const ASKED = (engine: Engine) => ({ state: 'refused', message: PERMISSION(engine), question: expect.any(Object) })

/** Who else is paired with the computer: their key, their sign-in, and what the pairing says they are. */
type Paired = { identity: Identity; token: string; as: Record<string, unknown> }

/** A computer of the account with an X11 clipboard, and the owner's phone, paired with it as the app. */
async function boot(options: DaemonOptions = {}, others: Paired[] = []) {
  const closing: Array<() => unknown> = []
  const close = async () => { while (closing.length) await closing.pop()!() }
  try {
    const backend = await FakeBackend.start()
    closing.push(() => backend.close())
    backend.experiments.agent_messages = true
    const machine = { ...ME, identity: newIdentity() }, owner = { identity: newIdentity(), token: 'e2e-token-phone' }
    backend.addMachine(machine)
    backend.addUser(owner.token)
    for (const { token } of others) backend.addUser(token)
    const d = await IsolatedDaemon.create({ ...options, submissionGate: true,
      env: { ...remoteSettings(backend), ADAPTER_COMPUTER_ID: ME.computerId, ...X11, ...options.env } })
    closing.push(() => d.close())
    assertLocalOnly(d.env, backend)
    await signIn(d, machine)
    await writeE2ee(d, {
      'identity.json': { priv: b64e(machine.identity.priv), pub: b64e(machine.identity.pub) },
      'paired.json': [{ ...owner, as: { label: 'phone', kind: 'viewer' } }, ...others]
        .map(({ identity, as }) => ({ identityPub: b64e(identity.pub), pairedAt: Date.now(), role: 'web', ...as })),
    })
    const clipboard = FakeClipboard.on(d)
    await d.start()
    const dial = async ({ identity, token }: Pick<Paired, 'identity' | 'token'> = owner): Promise<RelayPhone> => {
      await until('the computer on the relay', () => backend.nodeUp(ME.machineId) || null, 30_000)
      const phone = new RelayPhone({ backend, machineId: ME.machineId, identity, machinePub: machine.identity.pub, token, keepSessionWhenOffline: true })
      closing.push(() => phone.close())
      await phone.open()
      return phone
    }
    return { d, backend, clipboard, dial, phone: await dial(), close }
  } catch (error) { await close(); throw error }
}
type Rig = Awaited<ReturnType<typeof boot>>

const lines = <T>(file: string): T[] => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as T) : []
const of = (type: string, agent: Agent) => (frame: PhoneFrame) => frame.type === type && frame.agentId === agent.id

/** What a test does with [rig]'s daemon, from its phone. */
function hands({ d, phone }: Pick<Rig, 'd' | 'phone'>) {
  const root = d.engineConfig.root
  const notes = (agent: Agent): Note[] => lines<Note>(join(root, 'pictures')).filter((note) => note.agent === agent.name).map(({ agent: _, ...note }) => note as Note)
  /** Every Enter's text, whichever agent's. */
  const entered = (): string[] => lines<string>(join(root, 'submitted-prompts'))
  const rowOf = async (id: string) => (await phone.request('agents_list')).agents.find((one: any) => one.id === id)

  async function agent(engine: Engine, name: string): Promise<Agent> {
    const cwd = join(d.projectsDir, name)
    mkdirSync(cwd, { recursive: true })
    const made = await phone.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
    expect(made.error, JSON.stringify(made)).toBeUndefined()
    const row = await until(`${name} to bind its conversation`, async () => { const one = await rowOf(made.agent.id); return one?.sessionId && one.status === 'active' ? one : null }, 60_000, 100)
    return { id: row.id, pane: row.tmuxPane, name }
  }

  /** The stream of [agent]'s terminal, which files go up on. */
  const openTerminal = async ({ id }: Agent): Promise<string> => {
    const requestId = randomUUID()
    const answer = phone.next((frame) => ['terminal_ready', 'terminal_error'].includes(frame.type) && frame.payload?.requestId === requestId, 30_000, 'terminal_ready')
    phone.send('terminal_open', { requestId, agentId: id, protocolVersion: 3, cols: 100, rows: 30, takeover: true })
    const { payload } = await answer
    expect(payload?.streamId, JSON.stringify(payload)).toBeTruthy()
    return payload!.streamId
  }
  /** One file uploaded on [streamId], its one chunk sealed as the app seals it: what the begin and the end were answered. */
  const upload = async (streamId: string, name: string | null, words: string, keep: boolean): Promise<Record<string, any>> => {
    const bytes = Buffer.from(words), about = (...types: string[]) => (frame: PhoneFrame) => types.includes(frame.type) && frame.payload?.streamId === streamId
    const begun = phone.next(about('terminal_chunked_upload_begin_result'), 30_000, 'the upload to begin')
    phone.send('terminal_chunked_upload_begin', { streamId, uploadKind: name === null ? 'image' : 'file', totalBytes: bytes.length, ...(name === null ? {} : { filename: name }), ...(keep ? { keep } : {}) })
    const answer = (await begun).payload!
    if (!answer.accepted) return answer
    const ended = phone.next(about('terminal_paste_file_result', 'terminal_paste_image_result', 'terminal_error'), 30_000, 'the upload to end')
    // The client's own sealing, which RelayPhone has for frames alone.
    const { ws, crypto } = phone as unknown as { ws: WebSocket; crypto: RelaySessionCrypto }
    ws.send(crypto.encryptTerminal({ kind: name === null ? TerminalBinaryKind.imagePaste : TerminalBinaryKind.pasteFile, streamId, seq: 0, compressed: false, bytes })!, { binary: true })
    return (await ended).payload!
  }
  /** Puts [pictures], then [files], down for a message to [agent], as the app does on Send: their paths. */
  async function putDown(agent: Agent, pictures: string[], files: Record<string, string> = {}): Promise<string[]> {
    const streamId = await openTerminal(agent), paths: string[] = []
    for (const [name, words] of [...pictures.map((words) => [null, words] as const), ...Object.entries(files)]) {
      const { path } = await upload(streamId, name, words, true)
      expect(readFileSync(path, 'utf8')).toBe(words)
      paths.push(path)
    }
    phone.send('terminal_close', { streamId })
    return paths
  }

  const send = (agent: Agent, words: string, paths: string[] = [], messageId: string = randomUUID()): string => {
    expect(phone.send('message', { agentId: agent.id, content: [...(words ? [words] : []), ...paths].join('\n'), messageId })).toBe(true)
    return messageId
  }
  /** All the phone was told of that message, in order. */
  const told = (messageId: string) => phone.frames.filter((frame) => frame.type === 'message_outcome' && frame.payload?.messageId === messageId)
    .map((frame) => { const { messageId: _, ...rest } = frame.payload!; return rest })
  const ended = (messageId: string) => until('the phone to be told how its message ended', () => told(messageId).find(({ state }) => state !== 'waiting'), 60_000, 25)

  /** [agent] works until its `!until` file is written. */
  const works = async (agent: Agent, name: string): Promise<void> => {
    const began = phone.next(of('turn_started', agent), 45_000, 'its turn')
    send(agent, `!until ${name}`)
    await began
  }
  /** What [agent] asks next, once it can be answered: over a box that holds something Claude Code's permission takes no key,
   *  and the phone is told of a dialog with nothing to choose. */
  const nextQuestion = (agent: Agent): Promise<PhoneFrame> =>
    phone.next((frame) => of('commander_question', agent)(frame) && frame.payload?.questions?.length > 0, 45_000, 'commander_question')
  /** What [agent] asks is answered from the phone with the option at [row]. */
  const answer = async (agent: Agent, question: PhoneFrame, row = 0): Promise<void> => {
    const { requestId, questions: [{ q, options }] } = question.payload!
    const reply = phone.next((frame) => frame.type === 'question_response_result' && frame.payload?.requestId === requestId, 45_000, 'question_response_result')
    phone.send('question_response', { requestId, agentId: agent.id, answers: { [q]: options[row] } })
    expect((await reply).payload?.error).toBeUndefined()
  }
  const shows = (agent: Agent, words: string) => until(`${agent.name} to show "${words}"`, async () => (await d.capture(agent.pane)).includes(words) || null, 45_000, 50)
  /** What the prompt box of [agent] holds, by its row on the screen. */
  const box = async (agent: Agent): Promise<string> => (await d.capture(agent.pane)).split('\n').findLast((row) => /^[❯›]/.test(row))?.slice(1).trim() ?? ''
  const emptyBox = (agent: Agent) => until(`${agent.name}'s box to be empty`, async () => /^(?:Try |Ask Codex)/.test(await box(agent)) || null, 15_000, 50)

  return { root, notes, entered, agent, openTerminal, upload, putDown, send, told, ended, works, nextQuestion, answer, shows, box, emptyBox,
    /** The k-th picture [agent] takes is read, and shows, only once the answer is called. */
    holdPicture: ({ name }: Agent, place: number) => {
      const hold = join(root, `${name}.picture-${place}.hold`)
      writeFileSync(hold, '')
      return () => writeFileSync(`${hold}.release`, '')
    },
    noted: (agent: Agent, what: string, is: (notes: Note[]) => boolean) => until(`${agent.name} to note ${what}`, () => is(notes(agent)) || null, 45_000, 25),
    /** The files kept for messages, by name. */
    kept: () => readdirSync(join(d.dataDir, 'paste-drops')).filter((name) => name.startsWith('picture-') || name.startsWith('file-')) }
}
const took = (note: Note) => note.took ? [note.took] : []
const sentOf = (notes: Note[]) => notes.flatMap(({ sent, pictures }) => sent === undefined ? [] : [{ sent, pictures }])
const printed = ({ d, phone }: Pick<Rig, 'd' | 'phone'>) => onTestFailed(() => {
  console.log(`---- daemon log\n${d.log().split('\n').slice(-120).join('\n')}`)
  console.log(`---- the phone's last frames\n${phone.frames.slice(-40).map(({ type, payload }) => `${type} ${type === 'message_outcome' ? JSON.stringify(payload) : ''}`).join('\n')}`)
})

describe.skipIf(process.platform !== 'linux')('a message with pictures from the owner\'s phone', () => {
  let rig: Rig, on: ReturnType<typeof hands>
  beforeAll(async () => { rig = await boot(); on = hands(rig) })
  afterAll(() => rig?.close())
  // Whatever became of a message, none of its pictures is left on the computer.
  afterEach(() => { expect(on.kept().filter((name) => name.startsWith('picture-'))).toEqual([]) })

  it.each<[Engine, string]>([['claude', '[Image #1] [Image #2] '], ['codex', '[Image #1][Image #2]']])('%s: two pictures, a file and words go in as one message', async (engine, marks) => {
    printed(rig)
    expect((await rig.phone.request('terminal_capabilities')).features.keepFiles).toBe(true)
    const agent = await on.agent(engine, `two-${engine}`)
    const [red, blue, notes] = await on.putDown(agent, ['red', 'blue'], { 'notes.txt': 'three lines' })
    const id = on.send(agent, 'compare these', [red, blue, notes])
    await on.ended(id)
    expect(on.told(id)).toEqual([WAITS, SENT])
    // The file goes as its path, under the words, and stays its day.
    expect(sentOf(on.notes(agent))).toEqual([{ sent: `${marks}compare these\n${notes}`, pictures: ['red', 'blue'] }])
    expect(on.kept()).toContain(basename(notes))
    expect(rig.d.log()).toMatch(/\[inject\] \S+ pictures · taken · 2 · \d+ ms/)
  })

  it.each(ENGINES)('%s: a picture alone goes in', async (engine) => {
    printed(rig)
    const agent = await on.agent(engine, `alone-${engine}`)
    const id = on.send(agent, '', await on.putDown(agent, ['red']))
    await on.ended(id)
    expect(on.told(id)).toEqual([WAITS, SENT])
    expect(sentOf(on.notes(agent))).toEqual([{ sent: '[Image #1]', pictures: ['red'] }])
  })

  it('three agents and the terminal\'s picture key at once: each is given its own', async () => {
    printed(rig)
    const agents = await Promise.all([on.agent('claude', 'at-once-1'), on.agent('codex', 'at-once-2'), on.agent('claude', 'at-once-3')])
    const keyed = await on.agent('claude', 'at-once-key')
    const named = agents.map(({ name }) => [`${name} first`, `${name} second`])
    const paths: string[][] = []
    for (const [i, agent] of agents.entries()) paths.push(await on.putDown(agent, named[i]!))
    const streamId = await on.openTerminal(keyed)
    const ids = agents.map((agent, i) => on.send(agent, 'yours', paths[i]))
    expect(await on.upload(streamId, null, 'the key\'s', false)).toMatchObject({ outcome: 'clipboard' })
    await Promise.all(ids.map(on.ended))
    expect(ids.map(on.told)).toEqual(ids.map(() => [WAITS, SENT]))
    expect(agents.map((agent) => sentOf(on.notes(agent)).map(({ pictures }) => pictures))).toEqual(named.map((pictures) => [pictures]))
    await on.noted(keyed, 'its picture', (notes) => notes.some((note) => note.took !== undefined))
    expect(on.notes(keyed).flatMap(took)).toEqual(['the key\'s'])
  })

  it.each(ENGINES)('%s: a question open before the first picture is answered from the phone, and nothing was pressed', async (engine) => {
    printed(rig)
    const agent = await on.agent(engine, `before-${engine}`), paths = await on.putDown(agent, ['red'])
    await on.works(agent, agent.name)
    const asked = on.nextQuestion(agent)
    writeFileSync(join(on.root, `${agent.name}.permit`), 'printf hi')
    const question = await asked, copies = rig.clipboard.copies().length
    const id = on.send(agent, 'look', paths)
    await on.ended(id)
    expect(on.told(id)).toEqual([ASKED(engine)])
    expect(on.told(id)[0]!.question).toEqual({ id: question.payload!.requestId })
    await on.answer(agent, question)
    writeFileSync(join(on.root, `${agent.name}.release`), '')
    await on.shows(agent, 'ran printf hi')
    expect(on.notes(agent)).toEqual([])
    expect(rig.clipboard.copies()).toHaveLength(copies)
  })

  /** The agent asks once [pictures] of the message's two are in, and is answered from the phone. */
  const askedAt = async (engine: Engine, pictures: number, name: string) => {
    const agent = await on.agent(engine, name), paths = await on.putDown(agent, ['red', 'blue'])
    const began = rig.phone.next(of('turn_started', agent), 45_000, 'the turn that asks')
    on.send(agent, `!permitpicture ${pictures} printf hi`)
    await began
    const asked = on.nextQuestion(agent)
    const id = on.send(agent, 'look', paths)
    await on.answer(agent, await asked)
    await on.shows(agent, 'ran printf hi')
    await on.ended(id)
    return { agent, id }
  }

  it.each([['between the pictures', 1], ['after the last picture', 2]] as const)('claude, a question %s: they are taken out, and its answer from the phone goes in', async (_when, pictures) => {
    printed(rig)
    const { agent, id } = await askedAt('claude', pictures, `asks-at-${pictures}-claude`)
    expect(on.told(id)).toEqual([WAITS, ASKED('claude')])
    expect(on.notes(agent).flatMap(took)).toEqual(['red', 'blue'].slice(0, pictures))
    await on.emptyBox(agent)
    expect(sentOf(on.notes(agent))).toEqual([])
  })

  it.each([['between the pictures', 1], ['after the last picture', 2]] as const)('codex, a question %s: its answer from the phone goes in, and the phone hears that a picture may be left', async (_when, pictures) => {
    printed(rig)
    const { agent, id } = await askedAt('codex', pictures, `asks-at-${pictures}-codex`)
    expect(on.told(id)).toEqual([WAITS, LEFT])
    expect(await on.box(agent)).toMatch(/^\[Image #1\]/)
    expect(sentOf(on.notes(agent))).toEqual([])
  })

  it.each<[Engine, string]>([['claude', '[Image #1] [Image #2] look'], ['codex', '[Image #1][Image #2]look']])('%s, a question behind the words: its answer from the phone goes in, and the message goes once', async (engine, sent) => {
    printed(rig)
    const { agent, id } = await askedAt(engine, 0, `asks-behind-${engine}`)
    await until('its Enter', () => sentOf(on.notes(agent)).length || null, 45_000, 50)
    await until('the message\'s own turn', () => rig.phone.frames.some((frame) => of('turn_started', agent)(frame) && String(frame.payload?.userMessage).endsWith('look')) || null, 45_000, 50)
    expect(sentOf(on.notes(agent))).toEqual([{ sent, pictures: ['red', 'blue'] }])
    await until('the phone told that it went', () => on.told(id).at(-1)?.state === 'sent' || null, 15_000, 25)
    // In the prompt meanwhile, where the answer took its time.
    expect(on.told(id).filter(({ state }) => state !== 'in_prompt')).toEqual([WAITS, SENT])
  })

  it('a question while another agent has the clipboard ends the message that waits for it, and its answer goes in', async () => {
    printed(rig)
    const slow = await on.agent('claude', 'has-the-clipboard'), waits = await on.agent('claude', 'waits-for-it')
    const release = on.holdPicture(slow, 1)
    const theirs = await on.putDown(slow, ['red']), ours = await on.putDown(waits, ['blue'])
    await on.works(waits, waits.name)
    const first = on.send(slow, 'look', theirs)
    await on.noted(slow, 'the key', (notes) => notes.some((note) => note.pressed))
    const second = on.send(waits, 'look', ours)
    await until('it to wait for the clipboard', () => on.told(second).length || null, 15_000, 25)
    const asked = on.nextQuestion(waits)
    writeFileSync(join(on.root, `${waits.name}.permit`), 'printf hi')
    await on.answer(waits, await asked)
    expect(await on.ended(second)).toEqual(ASKED('claude'))
    // All this while the other one had it.
    expect(on.told(first)).toEqual([WAITS])
    release()
    await on.ended(first)
    expect(on.told(first)).toEqual([WAITS, SENT])
    expect(sentOf(on.notes(slow))).toEqual([{ sent: '[Image #1] look', pictures: ['red'] }])
    expect(on.notes(waits)).toEqual([])
    writeFileSync(join(on.root, `${waits.name}.release`), '')
  })

  it.each(ENGINES)('%s: somebody\'s copy in between is never sent for ours, and sent again it goes', async (engine) => {
    printed(rig)
    const agent = await on.agent(engine, `copied-${engine}`), release = on.holdPicture(agent, 1), since = rig.phone.frames.length
    const id = on.send(agent, 'look', await on.putDown(agent, ['red']))
    await on.noted(agent, 'the key', (notes) => notes.some((note) => note.pressed))
    await rig.clipboard.copy('a secret of theirs')
    release()
    await on.ended(id)
    expect(on.told(id)).toEqual([WAITS, COPIED])
    expect(on.notes(agent).flatMap(took)).toContain('a secret of theirs')
    await on.emptyBox(agent)
    const again = on.send(agent, 'look', await on.putDown(agent, ['red']))
    await on.ended(again)
    expect(on.told(again)).toEqual([WAITS, SENT])
    expect(sentOf(on.notes(agent)).map(({ pictures }) => pictures)).toEqual([['red']])
    expect(rig.phone.frames.slice(since).filter(of('error', agent))).toEqual([])
  })

  it.each(ENGINES)('%s: a picture the person takes out as the words come, and the rest is not sent without it', async (engine) => {
    printed(rig)
    const agent = await on.agent(engine, `taken-out-${engine}`), paths = await on.putDown(agent, ['red', 'blue'])
    writeFileSync(join(on.root, `${agent.name}.picture-gone`), '')
    const id = on.send(agent, 'look', paths)
    await on.ended(id)
    // Its Enter waits first, for a box that may only be half drawn.
    expect(on.told(id).map(({ state }) => state)).toEqual(['waiting', 'waiting', 'in_prompt'])
    expect(await on.box(agent)).toMatch(/^\[Image #2\] ?look/)
    expect(sentOf(on.notes(agent))).toEqual([])
  })

  it('a Codex that starts takes none at first: it is pressed again until it does, and the picture is there once', async () => {
    printed(rig)
    const agent = await on.agent('codex', 'starting'), starting = join(on.root, 'starting.starting')
    mkdirSync(starting)
    const id = on.send(agent, 'look', await on.putDown(agent, ['red']))
    await on.noted(agent, 'two keys it dropped', (notes) => notes.filter((note) => note.dropped).length === 2)
    rmdirSync(starting)
    await on.ended(id)
    expect(on.told(id)).toEqual([WAITS, SENT])
    expect(sentOf(on.notes(agent))).toEqual([{ sent: '[Image #1]look', pictures: ['red'] }])
  })

  it('the same message come twice is typed once, and come again once it is sent it hears so', async () => {
    printed(rig)
    const agent = await on.agent('claude', 'twice'), paths = await on.putDown(agent, ['red'])
    const id = on.send(agent, 'only once', paths)
    on.send(agent, 'only once', paths, id)
    await on.ended(id)
    await until('its picture gone', () => !existsSync(paths[0]!) || null, 15_000, 25)
    const before = on.told(id).length
    on.send(agent, 'only once', paths, id)
    await until('the last one answered', () => on.told(id).length > before || null, 30_000, 25)
    // Typed behind it, were one of the three still to come.
    await on.ended(on.send(agent, 'and then'))
    expect(new Set(on.told(id).map(({ state }) => state))).toEqual(new Set(['waiting', 'sent']))
    expect(sentOf(on.notes(agent))).toEqual([{ sent: '[Image #1] only once', pictures: ['red'] }])
    expect(on.entered().filter((line) => line.includes('only once'))).toHaveLength(1)
  })
})

describe.skipIf(process.platform !== 'linux')('a message with pictures, on a daemon of its own', () => {
  const closing: Array<() => unknown> = []
  afterEach(async () => { while (closing.length) await closing.pop()!() })

  it('Harness stopped between two pictures: nobody can say, and the next message waits until the person emptied the box', async () => {
    const rig = await boot(), { d, phone } = rig
    closing.push(rig.close)
    printed(rig)
    const on = hands(rig), agent = await on.agent('claude', 'stopped-between'), release = on.holdPicture(agent, 2)
    const id = on.send(agent, 'look', await on.putDown(agent, ['red', 'blue']))
    await on.noted(agent, 'the second key', (notes) => notes.filter((note) => note.pressed).length === 2)
    // A window here, which hears the end of any message: the relay's process is gone before that of one half typed is told.
    const window = await LocalClient.connect(d, { machineId: ME.machineId })
    closing.push(() => window.close())
    await d.stop()
    expect(window.frames.filter((frame) => frame.type === 'message_outcome' && frame.payload?.messageId === id).map((frame) => frame.payload?.state)).toEqual(['unknown'])
    // The second picture comes with nobody there to see it.
    release()
    await on.noted(agent, 'both pictures', (notes) => notes.flatMap(took).length === 2)
    await d.start()
    await until('the computer back on the relay', () => rig.backend.nodeUp(ME.machineId) || null, 30_000)
    await phone.open()
    const next = on.send(agent, 'and then')
    await until('the next message told to wait', () => phone.frames.some((frame) => /\bwaits\b/.test(String(frame.payload?.message))) || null, 30_000, 25)
    expect(on.entered()).toEqual([])
    // Two marks and the space between them, by the person at the terminal.
    await d.tmux.run('send-keys', '-t', agent.pane, 'BSpace', 'BSpace', 'BSpace')
    await on.ended(next)
    expect(on.told(next).at(-1)).toEqual(SENT)
    expect(on.entered()).toEqual(['and then'])
    expect(on.told(id).filter(({ state }) => !['waiting', 'unknown'].includes(state))).toEqual([])
    expect(on.kept().filter((name) => name.startsWith('picture-'))).toEqual([])
  })

  it('a guest\'s phone, another computer of the owner\'s and a teammate name the owner\'s picture: it is typed as text, and the picture is untouched', async () => {
    // As sharing the computer with the guest's account leaves the guest's phone (gateway/sharedTrust.ts), and as a computer pairs.
    const kim = { identity: newIdentity(), token: 'e2e-token-kim', as: { label: 'Kim', kind: 'viewer', shared: true, sharedWith: 'kim@acme.io' } }
    const laptop = { identity: newIdentity(), token: 'e2e-token-laptop', as: { label: 'laptop', kind: 'machine', machineId: 'd4'.repeat(16) } }
    const token = 'isolated-guest-token'
    // Shared machines' answer is the test's own, so nobody's account is needed for the guest: its agent runs as the owner's do.
    const rig = await boot({ noMaster: true, env: { HARNESS_NO_MASTER: '1', HARNESSD_SUPERVISED: '1', HARNESSD_SERVICE_TOKEN: token,
      HARNESSD_SERVICE_PROCESSES: 'sharedMachines', HARNESSD_SERVICES: 'sharedMachines' } }, [kim, laptop])
    closing.push(rig.close)
    const { d, backend } = rig, work = join(d.projectsDir, 'guest-work')
    printed(rig)
    mkdirSync(work, { recursive: true })
    let connected = false
    const sharedMachines = runServiceProcess({ name: 'sharedMachines', socketPath: d.socketPath, machineId: d.computerId, token, log: () => {},
      requests: { guestLaunch: async () => ({ ok: true, workspace: work, argv: [join(d.binDir, 'claude')], env: {} }) }, onConnected: () => { connected = true } })
    closing.push(() => sharedMachines.stop())
    await until('shared machines to reach the core', () => connected || null)

    const on = hands(rig), lead = await on.agent('claude', 'lead'), agent = await on.agent('claude', 'has-pictures')
    const [red] = await on.putDown(agent, ['red'])
    const untouched = () => { expect(readFileSync(red, 'utf8')).toBe('red'); expect(rig.clipboard.copies()).toEqual([]) }

    const phone = await rig.dial(kim), guest = hands({ d, phone })
    expect((await phone.request('terminal_capabilities')).features.keepFiles).not.toBe(true)
    const made = await phone.request('agent_create', { engine: 'claude' }, 60_000)
    expect(made.error, JSON.stringify(made)).toBeUndefined()
    const theirs = { id: made.agent.id, pane: made.agent.tmuxPane, name: 'guest-work' }
    const id = guest.send(theirs, 'look at this', [red])
    await guest.ended(id)
    expect(guest.told(id)).toEqual([SENT])
    expect(on.entered()).toEqual([`look at this\n${red}`])
    untouched()

    const computer = await rig.dial(laptop), fromLaptop = hands({ d, phone: computer })
    expect((await computer.request('terminal_capabilities')).features.keepFiles).not.toBe(true)
    const second = fromLaptop.send(agent, 'and at this', [red])
    await fromLaptop.ended(second)
    expect(fromLaptop.told(second)).toEqual([SENT])
    expect(on.entered().slice(1)).toEqual([`and at this\n${red}`])
    untouched()

    backend.agentMessages = { revision: 1, machines: [{ machineId: ME.machineId, name: ME.name }],
      tabs: [{ id: 'app', name: 'app', panes: [lead, agent].map(({ id }) => ({ machineId: ME.machineId, agentId: id })) }] }
    const window = await LocalClient.connect(d, { machineId: ME.machineId })
    closing.push(() => window.close())
    const messages = (payload: Record<string, unknown>) => window.request('agent_messages', { action: 'send', pane: lead.pane, ...payload }, 40_000)
    const name = await until('the teammate to be named', async () => /Teammates in tab "app":\n\s*(\S+)/.exec(String((await messages({})).roster))?.[1] ?? null, 60_000, 250)
    const sent = await messages({ to: [name], text: `look at this\n${red}` })
    expect(sent.error, JSON.stringify(sent)).toBeUndefined()
    // Behind the note Agent Messages puts before an agent's first one.
    expect(await until('it typed', () => on.entered()[2] ?? null, 45_000, 50)).toMatch(new RegExp(`look at this\\n${red}$`))
    untouched()
    expect(on.notes(agent)).toEqual([])
  })
})
