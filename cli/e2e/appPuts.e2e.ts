/**
 * An app's message goes with the app's own marked puts and waits for anyone else's (#6217), on the real daemon with the
 * stand-in Claude Code, a phone paired through the (fake) relay and a window on the computer. The phone puts a picture in
 * the agent's box from its terminal, as its own (`put: "app"`), and sends its message with `marksPuts` from its chat: one
 * prompt, the picture and the words, whether the message comes on another connection of the same pairing or after the
 * app was gone and came back. A prompt half typed in a Harness window is someone else's: the message waits, and is
 * refused once it has waited the 3 minutes a message waits for a box.
 *
 * The phone's picture goes as its file attach sends one (an upload of kind `file`, its path pasted in the box): the
 * picker's upload of kind `image` writes the computer's own clipboard, which is the host's here. Both are marked by the
 * same `put` (core/appPuts.spec.ts runs the picker's way).
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { TerminalBinaryKind } from '../src/lib/terminalBinary.js'
import { LocalClient, type Frame } from './harness/client.js'
import { CLI_ROOT, until, type IsolatedDaemon } from './harness/daemon.js'
import { startPhoneMachine, type PhoneMachine } from './harness/fleet.js'
import { RelayPhone, type PhoneFrame } from './harness/relayPhone.js'

const SHIM = resolve(CLI_ROOT, 'e2e/harness/clockShift.mjs')
const PICTURE = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex')
const CONTENT = 'what is in this picture?'

type AnyFrame = Frame | PhoneFrame
const of = (type: string, agentId: string) => (frame: AnyFrame) => frame.type === type && frame.agentId === agentId
const outcomeOf = (messageId: string) => (frame: AnyFrame) => frame.type === 'message_outcome' && frame.payload?.messageId === messageId
const outcomes = (client: { frames: AnyFrame[] }, messageId: string) => client.frames.filter(outcomeOf(messageId)).map((frame) => frame.payload)

describe('a message from an app goes with the app\'s own puts and waits for anyone else\'s', () => {
  let world: PhoneMachine | undefined, desk: LocalClient | undefined, scratch: string | undefined
  const phones: RelayPhone[] = []
  afterEach(async () => {
    desk?.close()
    for (const phone of phones.splice(0)) phone.close()
    await world?.close()
    if (scratch) rmSync(scratch, { recursive: true, force: true })
    world = undefined; desk = undefined; scratch = undefined
  })

  /** The computer, a window on it, a Claude Code agent whose box a turn has left known empty, and a way to the phone. */
  const fresh = async (env: Record<string, string> = {}) => {
    const w = world = await startPhoneMachine({ env })
    const { backend, machine } = w
    const d: IsolatedDaemon = machine.daemon
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-150).join('\n')}`) })
    const c = desk = await LocalClient.connect(d, { machineId: machine.machineId })
    const cwd = join(d.projectsDir, 'app-puts')
    mkdirSync(cwd, { recursive: true })
    const created = await c.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agent: { id: string; tmuxPane: string } = await until('the agent to bind its conversation', async () =>
      (await c.request('agents_list', {})).agents.find((row: any) => row.id === created.agent.id && row.sessionId), 60_000, 500)
    await c.turn(agent.id, 'an earlier ask')
    await until('the machine to be on the relay', () => backend.nodeUp(machine.machineId) || null, 30_000)
    /** A new connection of the phone's one pairing, as each of the app's sockets is. */
    const phone = async (): Promise<RelayPhone> => {
      const opened = new RelayPhone({ backend, machineId: machine.machineId, identity: w.phone.identity, machinePub: machine.identity.pub, token: w.phone.token })
      phones.push(opened)
      await opened.open(30_000)
      return opened
    }
    /** Every turn the agent began after the earlier ask, by its prompt. */
    const prompts = () => c.frames.filter((frame) => of('turn_started', agent.id)(frame) && frame.payload?.userMessage !== 'an earlier ask')
      .map((frame) => frame.payload?.userMessage)
    return { w, d, c, agent, phone, prompts }
  }

  /** The phone's terminal on the agent, and its picture put in the box as the app's own: the path the computer pasted. */
  const putPicture = async (phone: RelayPhone, d: IsolatedDaemon, agent: { id: string; tmuxPane: string }): Promise<{ path: string; streamId: string }> => {
    const requestId = randomUUID()
    phone.send('terminal_open', { requestId, protocolVersion: 3, agentId: agent.id, cols: 80, rows: 30 })
    const ready = await phone.waitFor((frame) => frame.type === 'terminal_ready' && frame.payload?.requestId === requestId, 30_000, 'terminal_ready')
    const streamId = ready.payload!.streamId as string
    const began = phone.next((frame) => frame.type === 'terminal_chunked_upload_begin_result' && frame.payload?.streamId === streamId, 30_000, 'the upload taken')
    phone.send('terminal_chunked_upload_begin', { streamId, uploadKind: 'file', filename: 'made-up-shot.png', totalBytes: PICTURE.length, put: 'app' })
    expect((await began).payload?.accepted).toBe(true)
    const pasted = phone.next((frame) => frame.type === 'terminal_paste_file_result' && frame.payload?.streamId === streamId, 30_000, 'the path pasted')
    expect(phone.sendBinary({ kind: TerminalBinaryKind.pasteFile, streamId, seq: 0, compressed: false, bytes: PICTURE })).toBe(true)
    const path = (await pasted).payload!.path as string
    await until('the picture in the box', async () => (await d.capture(agent.tmuxPane)).replace(/\s*\n\s*/g, '').includes(path.replace(/\s/g, '')) || null, 15_000, 250)
    return { path, streamId }
  }

  /** The phone's message from its chat, to a computer that reads its marks, and its turn's end. */
  const sendAndEnd = async (phone: RelayPhone, c: LocalClient, agentId: string, messageId: string) => {
    const since = c.frames.length
    phone.send('message', { agentId, content: CONTENT, messageId, marksPuts: true })
    const turn = await c.waitFor((frame) => of('turn_started', agentId)(frame) && String(frame.payload?.userMessage).includes(CONTENT), 45_000, 'its turn', since)
    await c.waitFor(of('turn_ended', agentId), 45_000, 'its turn to end', c.frames.indexOf(turn) + 1)
    await phone.waitFor((frame) => outcomeOf(messageId)(frame) && frame.payload?.state === 'sent', 30_000, 'told sent')
  }

  it('a picture the phone put, then its message, over a new connection of the same pairing: one prompt', async () => {
    const { d, c, agent, phone, prompts } = await fresh()
    const terminal = await phone()
    const { path } = await putPicture(terminal, d, agent)
    // The chat's own socket: another connection of the same pairing, the terminal's still open.
    const chat = await phone()
    expect(chat.connId).not.toBe(terminal.connId)
    const messageId = randomUUID()
    await sendAndEnd(chat, c, agent.id, messageId)
    expect(prompts()).toEqual([`${path}${CONTENT}`])
    expect(outcomes(chat, messageId)).toEqual([{ messageId, state: 'sent' }])
  })

  it('the app gone and back between them: one prompt', async () => {
    const { w, d, c, agent, phone, prompts } = await fresh()
    const before = await phone()
    const { path, streamId } = await putPicture(before, d, agent)
    const gone = before.connId
    before.close()
    // Gone from the relay, and its terminal let go of on the computer.
    await until('the app gone from the relay', () => !w.backend.webConnections(w.machine.machineId).includes(gone!) || null, 15_000, 100)
    const closed = new RegExp(`\\[terminal-stream\\] closed \\{\\s*streamId: '${streamId.slice(0, 8)}'`)
    await until('its terminal closed', () => closed.test(d.log()) || null, 15_000, 100)
    const after = await phone()
    const messageId = randomUUID()
    await sendAndEnd(after, c, agent.id, messageId)
    expect(prompts()).toEqual([`${path}${CONTENT}`])
    expect(outcomes(after, messageId)).toEqual([{ messageId, state: 'sent' }])
  })

  it('a half-typed prompt from a Harness window: the marked message waits, refused at 3 minutes, its words back', async () => {
    scratch = mkdtempSync(join(tmpdir(), 'app-puts-clock-'))
    const shift = join(scratch, 'shift')
    writeFileSync(shift, '0')
    const { d, c, agent, phone, prompts } = await fresh({ NODE_OPTIONS: `--import ${SHIM}`, E2E_CLOCK_SHIFT_FILE: shift })
    // The window's terminal, and a prompt half typed in it: a person's keys, which no app marks.
    const requestId = randomUUID()
    c.send('terminal_open', { requestId, protocolVersion: 3, agentId: agent.id, cols: 100, rows: 30 })
    const ready = await c.waitFor((frame) => frame.type === 'terminal_ready' && frame.payload?.requestId === requestId, 30_000, 'terminal_ready')
    const draft = 'half a made-up sentence'
    c.sendBinary({ kind: TerminalBinaryKind.input, streamId: ready.payload!.streamId as string, seq: 0, compressed: false, bytes: Buffer.from(draft) })
    await until('the draft to be drawn', async () => (await d.capture(agent.tmuxPane)).includes(draft) || null, 15_000, 250)

    const chat = await phone()
    const messageId = randomUUID()
    chat.send('message', { agentId: agent.id, content: CONTENT, messageId, marksPuts: true })
    await chat.waitFor(outcomeOf(messageId), 30_000, 'why it waits')
    expect(outcomes(chat, messageId)).toEqual([{ messageId, state: 'waiting', message: expect.stringMatching(/^Waiting: a prompt is half typed on .+\.$/) }])

    // The wall clock past the 3 minutes a message waits for a box (lib/sessionInput.ts PANE_WAIT_MAX_MS), as a laptop's
    // sleep moves it: the next read of the box gives up.
    writeFileSync(shift, String(3 * 60_000 + 5_000))
    const refused = await chat.waitFor((frame) => outcomeOf(messageId)(frame) && frame.payload?.state !== 'waiting', 30_000, 'its refusal')
    expect(refused.payload).toEqual({ messageId, state: 'refused', message: expect.stringMatching(/^Not sent\. /) })
    // Never typed: its words are the app's to give back, and the window's draft is as it was.
    const pane = await d.capture(agent.tmuxPane)
    expect(pane).toContain(draft)
    expect(pane).not.toContain(CONTENT)
    expect(prompts()).toEqual([])
  })
})
