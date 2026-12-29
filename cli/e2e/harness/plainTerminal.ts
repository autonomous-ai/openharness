/**
 * A plain Terminal as a person has it open: its shell, its stream to type and paste into by hand, and the messages sent
 * to it (terminalMessage.e2e.ts, terminalMessageWindows.e2e.ts, #6067). What its shell did is read from the files it wrote.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { expect } from 'vitest'
import { TerminalBinaryKind } from '../../src/lib/terminalBinary.js'
import type { LocalClient } from './client.js'
import { until } from './daemon.js'

/** Past the two Enters Harness once pressed after a message it saw nothing take: about 1.6 s and 3.3 s after it. */
const PAST_THE_RETRIES_MS = 5_000

export class PlainTerminal {
  private seq = 0
  private constructor(private readonly client: LocalClient, readonly id: string, private readonly cwd: string,
    private readonly streamId: string, private readonly since: number) {}

  /** [prompt]: what its shell shows once it reads what is typed. */
  static async open(client: LocalClient, cwd: string, prompt: RegExp): Promise<PlainTerminal> {
    mkdirSync(cwd, { recursive: true })
    const created = await client.request('agent_create', { engine: 'terminal', cwd }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const since = client.binaries.length, requestId = randomUUID()
    client.send('terminal_open', { requestId, protocolVersion: 3, agentId: created.agent.id, cols: 200, rows: 50 })
    const ready = await client.waitFor((frame) => ['terminal_ready', 'terminal_error'].includes(frame.type) && frame.payload?.requestId === requestId, 30_000, 'terminal_ready')
    expect(ready.type, JSON.stringify(ready)).toBe('terminal_ready')
    const { streamId } = ready.payload!
    // Kept as a window keeps it: the daemon closes a stream not heard from for 30 s.
    const alive = setInterval(() => { if (client.closed) clearInterval(alive); else client.send('terminal_alive', { streamId }) }, 5_000)
    const terminal = new PlainTerminal(client, created.agent.id, cwd, streamId, since)
    await until('the shell\'s prompt', () => prompt.test(terminal.shown()), 60_000)
    return terminal
  }

  /** All its stream has drawn, as text. */
  shown(): string {
    const drawn = this.client.binaries.slice(this.since).filter(({ streamId, kind }) => streamId === this.streamId && kind !== TerminalBinaryKind.sync)
    return stripVTControlCharacters(Buffer.concat(drawn.map(({ bytes }) => bytes)).toString('utf8'))
  }

  /** The lines its shell has written to [name], in its folder. */
  lines(name: string): string[] {
    const file = join(this.cwd, name)
    return existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean) : []
  }

  /** By hand, as a window's keystrokes come. */
  type(keys: string): void {
    this.client.sendBinary({ kind: TerminalBinaryKind.input, streamId: this.streamId, seq: this.seq++, compressed: false, bytes: Buffer.from(keys) })
  }

  /** By hand, as a window's paste comes. */
  paste(text: string): void {
    this.client.sendBinary({ kind: TerminalBinaryKind.paste, streamId: this.streamId, seq: 0, compressed: false, bytes: Buffer.from(text) })
  }

  /** Sent as a message, from the composer, by an app that saw [engine] there. What the app is told of it: its outcome, and
   *  the error an older app reads. */
  async send(content: string, engine = 'terminal'): Promise<() => Array<[string, string | undefined, string | undefined]>> {
    const from = this.client.frames.length
    this.client.send('message', { agentId: this.id, content, engine, messageId: randomUUID() })
    await this.client.waitFor((frame) => frame.type === 'message_outcome' && frame.agentId === this.id, 30_000, 'message_outcome', from)
    return () => this.client.frames.slice(from).filter((frame) => ['message_outcome', 'error'].includes(frame.type) && frame.agentId === this.id)
      .map((frame) => [frame.type, frame.payload?.state, frame.payload?.message])
  }

  /** One that is refused: the words the app is told, once with its outcome and once as the error an older app reads. */
  async refused(content: string, engine?: string): Promise<string> {
    const told = await this.send(content, engine)
    await until('the error of a refused message', () => told().length > 1)
    const words = told()[0][2]!
    expect(told()).toEqual([['message_outcome', 'refused', words], ['error', undefined, words]])
    return words
  }
}

/** A message meant for Claude Code, which ended there, is refused, and never ran: one sent to the Terminal after it did.
 *  [writes]: the command that adds its word to `ran-by`. */
export async function refusesAnAgentsMessage(terminal: PlainTerminal, writes: (word: string) => string): Promise<void> {
  expect(await terminal.refused(writes('agent'), 'claude')).toContain('Claude Code has ended')
  expect((await terminal.send(writes('terminal')))()).toEqual([['message_outcome', 'sent', undefined]])
  await until('the message to the Terminal to run', () => terminal.lines('ran-by').length > 0)
  expect(terminal.lines('ran-by')).toEqual(['terminal'])
}

/** [command] writes `asking` to `answers`, asks two questions, and writes each answer: the message's Enter is its only one. */
export async function leavesQuestionsUnanswered(terminal: PlainTerminal, command: string): Promise<void> {
  const told = await terminal.send(command)
  expect(told()[0]).toEqual(['message_outcome', 'sent', undefined])
  await until('the first question', () => terminal.lines('answers').length > 0)
  await new Promise((resolve) => setTimeout(resolve, PAST_THE_RETRIES_MS)) // The proof of an absence.
  expect(terminal.lines('answers')).toEqual(['asking'])
  expect(told()).toEqual([['message_outcome', 'sent', undefined]])
  // Both were asked: the person's own answers, one after the other, are taken.
  terminal.type('no\r')
  await until('the first answer', () => terminal.lines('answers').length > 1)
  terminal.type('yes\r')
  await until('the second answer', () => terminal.lines('answers').length > 2)
  expect(terminal.lines('answers')).toEqual(['asking', '1=[no]', '2=[yes]'])
}

/**
 * Several lines sent as a message do in a shell what the same lines pasted by hand, then Enter, do there: whether it holds
 * them for the Enter or runs each as it comes is the shell's. [pasted]: the paste by hand is in, its Enter to press.
 * [typed]: what is typed by hand after either, whose last line writes `end`.
 */
export async function severalLinesAreAPaste(byHand: PlainTerminal, sent: PlainTerminal, lines: string[],
  pasted: () => boolean, typed: string[]): Promise<void> {
  byHand.paste(lines.join('\n'))
  await until('the lines pasted by hand', pasted)
  byHand.type('\r')
  const told = await sent.send(lines.join('\n'))
  expect(told()).toEqual([['message_outcome', 'sent', undefined]])
  for (const terminal of [byHand, sent]) {
    await until('the first line to run', () => terminal.lines('ran').length > 0)
    for (const line of typed) terminal.type(`${line}\r`)
    await until('the last line to run', () => terminal.lines('ran').at(-1) === 'end')
  }
  expect(sent.lines('ran')[0]).toBe('a')
  expect(sent.lines('ran')).toEqual(byHand.lines('ran'))
}
