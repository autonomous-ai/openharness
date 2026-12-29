/**
 * A phone's kept pictures on a real Linux computer (#6162): the real daemon from a CLI bundle (KEEPS_ON has linux), real
 * Claude Code and Codex, each against a stand-in model on 127.0.0.1 with a made-up key, and a phone that speaks the
 * phone's frames over the fake relay: `terminal_capabilities` (must offer `keepFiles`), `keep: true` uploads in 256 KiB
 * chunks, then one `message` whose last lines are the kept paths. A row passes only when the model got exactly the
 * pictures sent, in order, as pictures, and the words as written; each test picture is one plain colour of its own
 * (keptPictures/pictures.ts), so the model's request says which came. Evidence goes to KEPT_OUT, with colours, sizes,
 * counts and times only: no picture bytes, paths or words of a conversation.
 *
 * It runs in containers with no network, through keptPictures/run.sh, by hand. PR CI's linux-e2e and the nightly leave
 * it out (scripts/ci-plan.py LINUX_E2E_NEVER, vitest.e2e.ci.config.ts); with its variables unset only the kit's own
 * checks run, and the proof is one skipped case.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readdirSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { request } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { b64e, type Identity } from '../src/lib/e2ee/core.js'
import { CLI_ROOT, until } from './harness/daemon.js'
import { askOf, claudeAsks, codexAskOf, personTexts, startClaudeStub, type Ask, type MessagesBody } from './keptPictures/claudeStub.js'
import { COLOURS, jpeg, nearestColour, png, readPicture } from './keptPictures/pictures.js'
import { engineVersion, guestKey, machineKey, quotedPath, trusted, World, type Agent, type EngineName, type GatewayAttempt } from './keptPictures/world.js'

/** One POST to the stub, and its answer's text. */
function post(base: string, path: string, body: object): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
      let text = ''
      res.setEncoding('utf8').on('data', (part) => { text += part }).on('end', () => resolve({ status: res.statusCode ?? 0, text }))
    })
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
}

describe('the test pictures', () => {
  it('a PNG reads back as its own colour, size and kind', () => {
    expect(readPicture(png('teal', 40, 30))).toMatchObject({ kind: 'png', width: 40, height: 30, colour: 'teal' })
  })

  it('a JPEG reads back as its own colour, size and kind, at the photo\'s 1,600 px too', () => {
    for (const colour of ['red', 'blue', 'yellow', 'grey', 'black', 'white']) {
      expect(readPicture(jpeg(colour, 64, 48)), colour).toMatchObject({ kind: 'jpeg', width: 64, height: 48, colour })
    }
    expect(readPicture(jpeg('orange', 1600, 1200))).toMatchObject({ kind: 'jpeg', width: 1600, height: 1200, colour: 'orange' })
  })

  it('a JPEG made as large as a photo still reads as its colour', () => {
    const photo = jpeg('magenta', 1600, 1200, 250_000)
    expect(photo.length).toBeGreaterThan(240_000)
    expect(photo.length).toBeLessThan(260_000)
    expect(readPicture(photo)).toMatchObject({ kind: 'jpeg', colour: 'magenta' })
  })

  it('a stored PNG is as large as its pixels: the 8 MB picture, under the 8 MiB a keep takes', () => {
    const big = png('purple', 1600, 1300, true)
    expect(big.length).toBeGreaterThan(8_000_000)
    expect(big.length).toBeLessThanOrEqual(8 * 1024 * 1024)
    expect(readPicture(big)?.colour).toBe('purple')
  })

  it('a colour far from every test colour is none of them, and other bytes are no picture', () => {
    expect(nearestColour([128, 200, 128])).toBeNull()
    expect(readPicture(Buffer.from('not a picture'))).toBeNull()
  })
})

describe('the stand-in model for Claude Code', () => {
  it('reads a tool\'s result whose content is a string, as Claude Code sends a Read\'s', () => {
    const ask = askOf({ model: 'claude-stub', messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: '     1\tthe notes' }] }] } as MessagesBody)
    expect(ask.tool).toBe(true)
    expect(ask.toolTexts).toEqual(['     1\tthe notes'])
    expect(ask.texts).toEqual([])
  })

  const PICTURE = png('green', 8, 8)
  const turn = (stream: boolean): MessagesBody => ({
    model: 'claude-stub', stream, tools: [{ name: 'Bash' }],
    messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PICTURE.toString('base64') } },
      { type: 'text', text: 'the words' },
    ] }],
  })

  it('streams an answer as the Messages API does, and reads the ask\'s pictures and words', async () => {
    const stub = await startClaudeStub()
    try {
      const { status, text } = await post(stub.base, '/v1/messages?beta=true', turn(true))
      expect(status).toBe(200)
      const events = [...text.matchAll(/^event: (\S+)$/gm)].map((m) => m[1])
      expect(events).toEqual(['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop'])
      expect(text).toContain('"stop_reason":"end_turn"')
      expect(stub.turns).toHaveLength(1)
      expect(askOf(stub.turns[0]!)).toEqual({ images: [{ mediaType: 'image/png', bytes: PICTURE.length, kind: 'png', width: 8, height: 8, colour: 'green' }], texts: ['the words'], tool: false, toolTexts: [], toolImages: [] })
    } finally {
      await stub.close()
    }
  })

  it('asks for a tool when the script says so, holds until let go, and answers a side request apart', async () => {
    let n = 0
    const stub = await startClaudeStub({ script: () => (++n === 1 ? { hold: true } : { tool: 'Bash', input: { command: 'true' } }) })
    try {
      const pending = post(stub.base, '/v1/messages', turn(true))
      const side = await post(stub.base, '/v1/messages', { model: 'claude-stub', messages: [{ role: 'user', content: 'a title' }] })
      expect(JSON.parse(side.text)).toMatchObject({ type: 'message', content: [{ type: 'text' }] })
      expect(stub.turns).toHaveLength(1)
      stub.release()
      const { text } = await pending
      expect(text).toContain('"type":"tool_use"')
      expect(text).toContain('"stop_reason":"tool_use"')
      const whole = await post(stub.base, '/v1/messages', turn(false))
      expect(JSON.parse(whole.text)).toMatchObject({ content: [{ type: 'tool_use', name: 'Bash', input: { command: 'true' } }] })
      expect((await post(stub.base, '/v1/messages/count_tokens', turn(false))).status).toBe(200)
      expect((await post(stub.base, '/v1/other', {})).status).toBe(404)
      expect(stub.other).toEqual(['POST /v1/other'])
    } finally {
      await stub.close()
    }
  })

  it('reads a tool result\'s pictures as the tool\'s', () => {
    const body: MessagesBody = { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg('pink', 16, 16).toString('base64') } },
    ] }] }] }
    expect(askOf(body)).toMatchObject({ images: [], toolImages: [{ mediaType: 'image/jpeg', kind: 'jpeg', colour: 'pink' }], texts: [], tool: true })
  })

  it('reads the words and pictures beside a tool\'s result as the person\'s, as a message that waited through a No comes', () => {
    const body: MessagesBody = { tools: [{ name: 'Bash' }], messages: [{ role: 'user', content: [
      { type: 'tool_result', tool_use_id: 't', is_error: true, content: 'The user doesn\'t want to proceed with this tool use.' },
      { type: 'text', text: '[Request interrupted by user for tool use]' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PICTURE.toString('base64') } },
      { type: 'text', text: 'the words' },
    ] }] }
    const ask = askOf(body)
    expect(ask.tool).toBe(true)
    expect(ask.toolTexts).toEqual(['The user doesn\'t want to proceed with this tool use.'])
    expect(ask.images.map((image) => image.colour)).toEqual(['green'])
    expect(personTexts(ask)).toEqual(['the words'])
    // The person's ask, though it carries a tool's result; a result alone is none.
    const alone: MessagesBody = { tools: [{ name: 'Bash' }], messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'done' }] }] }
    expect(claudeAsks([body, alone]).map(personTexts)).toEqual([['the words']])
  })
})

describe('the proof\'s gate', () => {
  const run = (fields: Partial<Run>): Run => ({ row: 16, engine: 'claude', run: 1, ok: false, reasons: [], ...fields })

  it('fails on every run not OK but a limit of main\'s own, a reason given or not; a measure beside the rows is none', () => {
    expect(failures([run({ reasons: ['begin accepted'] })])).toHaveLength(1)
    expect(failures([run({ notProven: 'guest: its key never trusted by sharing' })])).toHaveLength(1)
    expect(failures([run({})])).toHaveLength(1)
    expect(failures([run({ row: 20, limit: 'a space in the data folder' })])).toHaveLength(0)
    expect(failures([run({ row: 0 })])).toHaveLength(0)
    expect(failures([run({ ok: true, notProven: 'an empty folder sets no timer' })])).toHaveLength(0)
  })
})

describe('a message\'s outcome, as the phone is told it', () => {
  it('a refusal says why; none at all is a fault too', () => {
    expect(outcomeFaults('final outcome', { state: 'refused' })).toEqual(['final outcome refused without words'])
    expect(outcomeFaults('final outcome', { state: 'refused', message: 'The message could not be delivered to the agent.' })).toEqual([])
    expect(outcomeFaults('final outcome', { state: 'sent' })).toEqual([])
    expect(outcomeFaults('final outcome', null)).toEqual(['no final outcome'])
  })
})

describe('a final outcome, against what reached the model', () => {
  it('refused yet asked whole, told sent yet never asked, or asked more than once: each a fault', () => {
    expect(deliveryFaults({ state: 'refused', message: 'why' }, 1, 1)).toEqual(['told refused, but the words reached the model with all their pictures'])
    expect(deliveryFaults({ state: 'refused', message: 'why' }, 0, 0)).toEqual([])
    expect(deliveryFaults({ state: 'sent' }, 0, 0)).toEqual(['told sent, never asked'])
    expect(deliveryFaults({ state: 'sent' }, 1, 1)).toEqual([])
    expect(deliveryFaults({ state: 'sent' }, 2, 2)).toEqual(['went more than once'])
  })
})

describe('Codex\'s asks, as its stub keeps them', () => {
  it('reads the last user message\'s input_image and input_text parts, in order', () => {
    const url = (bytes: Buffer, type: string) => `data:${type};base64,${bytes.toString('base64')}`
    const body = { input: [
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'an earlier ask' }] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] },
      { type: 'message', role: 'user', content: [
        { type: 'input_image', image_url: url(png('cyan', 4, 4), 'image/png') },
        { type: 'input_image', image_url: url(jpeg('brown', 16, 8), 'image/jpeg') },
        { type: 'input_text', text: 'the words' },
      ] },
    ] }
    const ask = codexAskOf(body)
    expect(ask.images.map((image) => [image.mediaType, image.colour, image.width, image.height])).toEqual([['image/png', 'cyan', 4, 4], ['image/jpeg', 'brown', 16, 8]])
    expect(ask.texts).toEqual(['the words'])
    expect(ask.tool).toBe(false)
  })

  it('takes a kept file\'s path from the words as they quote it, a space and a quote in it', () => {
    expect(quotedPath(['Read the notes.', "'/home/node/data dir/kept-files/file-0a1b2c3d-my notes.txt'"]))
      .toEqual({ quoted: "'/home/node/data dir/kept-files/file-0a1b2c3d-my notes.txt'", path: '/home/node/data dir/kept-files/file-0a1b2c3d-my notes.txt' })
    expect(quotedPath(["'/k/it'\\''s.txt'"])?.path).toBe("/k/it's.txt")
    expect(quotedPath(['/k/file-0a1b2c3d-my notes.txt'])).toBeNull()
  })

  it('reads the engine\'s own box, not the messages above it', () => {
    const rule = '─'.repeat(60)
    const claude = ['❯ [Image #1] sent before', '  ⎿  [Image #1]', '', '● Stub answer', rule, '❯ [Image #2] given back,', '  wrapped', rule, '  ⏵⏵ auto mode on'].join('\n')
    expect(boxText('claude', claude)).toBe('❯ [Image #2] given back, wrapped')
    expect(boxText('claude', 'no box')).toBe('')
    const codex = ['› [Image #1] sent before', '• Working', '› [Image #1] given', '  back', '', '  stub-model default'].join('\n')
    expect(boxText('codex', codex)).toBe('› [Image #1] given back')
  })

  it('reads two messages that went together as one ask, and leaves Codex\'s own messages out', () => {
    const body = { input: [
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions for /work' }] },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>a</environment_context>' }] },
      { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:image/png;base64,${png('red', 2, 2).toString('base64')}` }, { type: 'input_text', text: 'first' }] },
      { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:image/png;base64,${png('blue', 2, 2).toString('base64')}` }, { type: 'input_text', text: 'second' }] },
    ] }
    const ask = codexAskOf(body)
    expect(ask.images.map((image) => image.colour)).toEqual(['red', 'blue'])
    expect(ask.texts).toEqual(['first', 'second'])
  })
})

const BUNDLE = process.env.KEPT_BUNDLE
const OUT = process.env.KEPT_OUT
/** `claude=<prefix>:codex=<prefix>`: each engine's install, `<prefix>/bin/<engine>`. */
const ENGINES = process.env.KEPT_ENGINES
/** `<n>/<of>`: this container's share of the runs, every <of>th from the <n>th. */
const SHARD = process.env.KEPT_SHARD ?? '1/1'
/** Which rows run, `1,3`; all when unset. */
const ROWS = process.env.KEPT_ROWS
/** At most this many runs of each row (a smoke run); each row's own count when unset. */
const RUNS = Number(process.env.KEPT_RUNS) || Infinity
/** Debug files kept in the out folder's debug/: each failed run's pane and its ask's texts, row 9's pane after each
 *  Escape, the reads row 25 saw, and each computer's daemon log, with every kept and temporary path taken out. Off by
 *  default: they hold the engines' own screens and the probe's words. */
const DEBUG = process.env.KEPT_DEBUG === '1'
/** A small disk of its own, to fill (row 24): run.sh mounts one. */
const FULL = process.env.KEPT_FULL
const MIN = 60_000

const installs: Array<[EngineName, string]> = BUNDLE && OUT && ENGINES
  ? ENGINES.split(':').map((pair) => pair.split('=') as [EngineName, string]).filter(([engine, prefix]) => (engine === 'claude' || engine === 'codex') && !!prefix)
  : []

/** A test picture to send: its kind and colour, and its bytes. */
interface Sent { kind: 'png' | 'jpeg'; colour: string; bytes: Buffer }
const PALETTE = Object.keys(COLOURS)
const pngOf = (colour: string, w = 400, h = 300): Sent => ({ kind: 'png', colour, bytes: png(colour, w, h) })
const jpegOf = (colour: string, w = 1600, h = 1200): Sent => ({ kind: 'jpeg', colour, bytes: jpeg(colour, w, h) })
const colourAt = (n: number) => PALETTE[n % PALETTE.length]!

/** One run's record: what the evidence may say. */
interface Run {
  row: number; engine: EngineName; run: number; ok: boolean; reasons: string[]
  sent?: Array<{ kind: string; colour: string; bytes: number }>
  got?: Array<{ mediaType: string; kind: string | null; colour: string | null; width: number; height: number; bytes: number }>
  wordsAsWritten?: boolean; outcome?: string | null; marks?: number; pathShown?: boolean; ms?: Record<string, number>
  /** Not OK and not a failure of keeping: a limit of main's own that stops the row before it keeps anything. */
  limit?: string
  /** A part of the row's case this run does not prove; the table says so beside the row. */
  notProven?: string
  [k: string]: unknown
}

/** A run's own fields, its row, engine and run given beside them. (`Omit` of a type with an index signature keeps
 *  only the signature, so `ok` and `reasons` are named here.) */
type RunFields = { ok: boolean; reasons: string[]; limit?: string; notProven?: string; [k: string]: unknown }

/** The engines' own labels for a picture in the words they send, taken out before the words are compared: its mark,
 *  and Claude Code's line naming where the picture came from (`[Image: source: <path>]`). */
const LABELS = /\[Image #\d+\]|\[Image: source: [^\]]*\]|<\/?image[^>]*>/gi
const flat = (text: string) => text.replace(LABELS, ' ').replace(/\s+/g, ' ').trim()
/** Whether the model's ask carries [words] as written, and nothing more but the engine's labels. */
function wordsAsWritten(ask: Ask, words: string): boolean {
  return flat(personTexts(ask).join('\n')) === flat(words)
}

/** An engine's mark for a picture; Codex wraps a long row of them itself, a mark split over two rows. */
const MARK = /\[Image\s+#(\d+)\]/g

function networkCheck(): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '1.1.1.1', port: 443 })
    socket.setTimeout(5_000)
    socket.once('connect', () => { socket.destroy(); reject(new Error('the container reaches the network; run it through run.sh (--network none)')) })
    socket.once('timeout', () => { socket.destroy(); resolve('timed out after 5 s') })
    socket.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message))
  })
}

/** The runs that fail the proof: every row's run not OK but a limit of main's own (a part not proven in a run not OK
 *  fails it too). The measures beside the rows (row 0) are recorded, never failed. */
function failures(runs: Run[]): Run[] {
  return runs.filter((run) => !run.ok && run.row !== 0 && !run.limit)
}

/** What is wrong with a final outcome against what reached the model: [times] the words stand in its history, [whole]
 *  of them with every picture. Told refused, yet they went whole; told sent, yet never asked; asked more than once. */
function deliveryFaults(final: Record<string, any> | null | undefined, times: number, whole: number): string[] {
  const faults: string[] = []
  if (times > 1) faults.push('went more than once')
  if (final?.state === 'refused' && whole > 0) faults.push('told refused, but the words reached the model with all their pictures')
  if (final?.state === 'sent' && times === 0) faults.push('told sent, never asked')
  return faults
}

/** What is wrong with an outcome the phone was told: none, or a refusal that does not say why. */
function outcomeFaults(label: string, outcome: Record<string, any> | null | undefined): string[] {
  if (!outcome) return [`no ${label}`]
  return outcome.state === 'refused' && !outcome.message ? [`${label} refused without words`] : []
}

class Proof {
  readonly runs: Run[] = []
  /** Rows whose conversation the phone read back (row 23), once a shard. */
  readonly tailed = new Set<number>()
  /** Keys trusted on the shared computer that may not keep: a guest's, another computer's (row 16). */
  keys: Record<string, Identity> = {}
  readonly out: string
  constructor(readonly engine: EngineName, shard: string) {
    this.out = join(OUT!, `${engine}-${shard.replace('/', 'of')}`)
    mkdirSync(this.out, { recursive: true })
  }

  evidence(line: string): void {
    const text = `${new Date().toISOString()} ${line}`
    appendFileSync(join(this.out, 'evidence.log'), `${text}\n`)
    console.log(`[${this.engine}] ${text}`)
  }

  record(run: Run): void {
    // A run not OK says why: a limit, a part not proven, or a reason.
    if (!run.ok && !run.limit && !run.reasons.length) run.reasons.push(run.notProven ? `not proven: ${run.notProven}` : 'not OK, no reason recorded')
    this.runs.push(run)
    appendFileSync(join(this.out, 'runs.jsonl'), `${JSON.stringify(run)}\n`)
    const said = run.ok ? 'OK' : run.limit ? `main's limit: ${run.limit}` : run.reasons.length ? `failed: ${run.reasons.join(' · ')}` : 'not proven'
    this.evidence(`row ${run.row} run ${run.run}: ${said}${run.notProven ? ` (not proven: ${run.notProven})` : ''}`)
  }

  /** A pane or a log of [world]'s, its paths taken out (`scrub`); only with KEPT_DEBUG=1. */
  snap(world: World, label: string, text: string): void {
    this.snapText(label, scrub(text, world))
  }

  /** [text], its paths already taken out. */
  snapText(label: string, text: string): void {
    if (!DEBUG) return
    mkdirSync(join(this.out, 'debug'), { recursive: true })
    writeFileSync(join(this.out, 'debug', `${label}.txt`), text)
  }
}

/** Each row's runs, each engine. Rows on the shard's shared computer (26: rows 3 and 6 at once, a PNG, a JPEG and a file
 *  with words): */
const SHARED: Record<number, number> = { 1: 10, 2: 10, 3: 20, 4: 5, 5: 10, 6: 5, 7: 5, 8: 10, 9: 10, 10: 5, 12: 3, 14: 5, 15: 3, 16: 3, 17: 3, 25: 3, 26: 5 }
/** Rows on a computer of their own: the clock moved (13, and 18's sweep), WSL (16), the slow line (19), a space in the data
 *  folder (20, a computer each run), the Harness restarted (21), the disk full (24). Each row stays whole on one shard.
 *  Row 16's runs here are its WSL part. */
const OWN: Record<number, number> = { 13: 3, 16: 3, 18: 5, 19: 5, 20: 5, 21: 3, 24: 3 }
/** Measured beside the rows, not one of them: what a bare pasted path does in an engine's permission dialog. */
const PASTE_PROBE_RUNS = 5
/** And whether a prompt half typed in the box holds the phone's message, as #6217 says it does. */
const DRAFT_PROBE_RUNS = 3
const NOT_DELIVERED = 'The message could not be delivered to the agent.'
const COMMANDS = "Commands can't take a picture. Send it on its own."
const NO_ROOM = 'No room on the computer for this picture.'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Any path under the temporary folder, or under the small disk: the test homes, data folders and kept files. */
const TEMPORARY = new RegExp(`(?:${[tmpdir(), ...(FULL ? [FULL] : [])].map(escaped).join('|')})/[^\\s'"\\])]*`, 'g')
/** [text] with no path of the run in it: the kept folder, the data folder and the test home of [world], and [paths] (a
 *  space in them leaves the pattern after them a piece), then anything else under the temporary folder or the small disk. */
function scrub(text: string, world?: World, ...paths: string[]): string {
  const literal = world ? [world.keptFolder, world.daemon.dataDir, world.daemon.root, ...paths] : paths
  return literal.reduce((out, path) => out.split(path).join('<tmp>'), text).replace(TEMPORARY, '<tmp>')
}

interface PicturedOptions {
  file?: { bytes: Buffer; name: string }
  /** How long the message may take to end, and its model to be asked (the slow line's are minutes). */
  ms?: number
  /** A row's own check once the turn ended: its findings into the record, its reasons beside the others. */
  check?: (record: Run, reasons: string[]) => Promise<void> | void
}

/**
 * One message of pictures (and a file) from the phone: each kept, then the message; read the pane until the turn ends.
 * OK: every picture kept, the outcome `sent`, the model given exactly these pictures in order and the words as written,
 * the pane showing a mark per picture and never a kept path once they are in.
 */
async function pictured(proof: Proof, world: World, agent: Agent, streamId: string, row: number, run: number, sent: Sent[], words: string,
  options: PicturedOptions = {}): Promise<Run> {
  const ms = options.ms ?? 2 * MIN
  const reasons: string[] = []
  const record: Run = { row, engine: world.engine, run, ok: false, reasons, sent: sent.map((s) => ({ kind: s.kind, colour: s.colour, bytes: s.bytes.length })) }
  const paths: string[] = []
  let filePath = ''
  const began = performance.now()
  for (const picture of sent) {
    const kept = await world.keep(streamId, picture.bytes, 'image')
    if (!kept.path) { reasons.push(`not kept (${kept.code ?? kept.resultCode ?? 'refused'})`); break }
    paths.push(kept.path)
    world.count(picture.kind === 'png' ? 'paste_drops_kept_png' : 'paste_drops_kept_jpeg')
  }
  if (options.file && !reasons.length) {
    const kept = await world.keep(streamId, options.file.bytes, 'file', { filename: options.file.name })
    if (!kept.path) reasons.push(`file not kept (${kept.code ?? kept.resultCode ?? 'refused'})`)
    else { filePath = kept.path; paths.push(kept.path); world.count('paste_drops_kept_file') }
  }
  if (reasons.length) { proof.record(record); return record }
  const uploaded = performance.now()
  const asksBefore = world.model.asks().length
  const deskSince = world.desk.frames.length
  const { messageId, at } = world.send(agent, words, paths)
  // The pane, read until the message ends and the model has its ask: the marks it showed, and whether a path showed.
  // A path may show while the engine reads a paste (Codex draws it, then its mark): only one still shown once every
  // mark is in the box is the box showing a bare path. A file's path is words, and shows.
  // The pane keeps the agent's earlier messages and their marks: this message's are those right before its words (a
  // message of pictures alone goes to a fresh agent, whose pane has no others). The first mark's time: the pane's marks
  // more than before it was sent.
  let marks = 0, pathShown = false, pathWhilePasting = false, firstMark = 0, last = ''
  let ending: Record<string, any> | null = null
  let settled = false
  const before = (await world.capture(agent)).match(MARK)?.length ?? 0
  const ours = words ? new RegExp(`((?:\\[Image\\s+#\\d+\\]\\s*)+)${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g') : null
  const done = world.ending(messageId, ms).then((value) => { ending = value; settled = true })
  while (!settled || world.model.asks().length === asksBefore) {
    const screen = await world.capture(agent)
    last = screen
    if ((screen.match(MARK)?.length ?? 0) > before && !firstMark) firstMark = performance.now() - at
    const flat = screen.replace(/\s+/g, ' ')
    const groups = ours ? [...flat.matchAll(ours)].map((m) => m[1]!) : [flat]
    const shown = Math.max(0, ...groups.map((group) => new Set([...group.matchAll(MARK)].map((m) => m[1])).size))
    marks = Math.max(marks, shown)
    const bare = paths.filter((path) => path !== filePath).some((path) => screen.includes(path))
    if (bare) {
      if (marks >= sent.length) pathShown = true
      else pathWhilePasting = true
    }
    if (performance.now() - at > ms) break
    await sleep(100)
  }
  await done
  const enter = ending ? performance.now() - at : 0
  const outcome = (ending as Record<string, any> | null)?.state ?? null
  record.outcome = outcome
  if (outcome) world.count(`message_pictures_${world.engine}_${outcome}`)
  else world.late.add(messageId)
  const ask = world.model.asks()[asksBefore]
  const ended = await world.turnEnded(agent, deskSince, MIN)
  record.got = ask?.images.map(({ mediaType, kind, colour, width, height, bytes }) => ({ mediaType, kind, colour, width, height, bytes })) ?? []
  const texts = ask ? personTexts(ask) : []
  // A file's path stays a line under the words; the words, that line taken out, are as written.
  // Quoted as a picture's path is, so that a space in the folder or the name stays one path.
  const fileWords = filePath ? `'${filePath}'` : ''
  const fileLine = !!filePath && texts.join('\n').split('\n').some((line) => line.replace(LABELS, '').trim() === fileWords)
  if (filePath) record.fileLineUnderWords = fileLine
  record.wordsAsWritten = !!ask && wordsAsWritten({ ...ask, texts: texts.map((text) => filePath ? text.split(fileWords).join('') : text) }, words)
  record.sourceLines = texts.join('\n').match(/\[Image: source: /g)?.length ?? 0
  record.marks = marks
  record.pathShown = pathShown
  record.pathWhilePasting = pathWhilePasting
  record.ms = { uploads: Math.round(uploaded - began), firstMark: Math.round(firstMark), enter: Math.round(enter) }
  if (outcome !== 'sent') reasons.push(`outcome ${outcome ?? `none within ${ms / 1000} s`}`)
  if (!ask) reasons.push('the model got no ask')
  else {
    const want = sent.map((s) => s.colour).join(',')
    const got = ask.images.map((image) => image.colour ?? '?').join(',')
    if (got !== want) reasons.push(`pictures ${got || 'none'}, not ${want}`)
    if (!ask.images.every((image) => image.kind !== null && image.mediaType.startsWith('image/'))) reasons.push('a picture not as a picture')
    if (!record.wordsAsWritten) reasons.push('the words not as written')
    if (filePath && !fileLine) reasons.push('the file\'s path not a quoted line under the words')
  }
  if (marks < sent.length) reasons.push(`marks ${marks} of ${sent.length}`)
  if (pathShown) reasons.push('a kept path shown with the marks')
  if (!ended) reasons.push('no turn end within 60 s')
  await options.check?.(record, reasons)
  record.ok = reasons.length === 0
  // A run that failed may leave its pictures or words in the box, which the next message would wait behind: the next
  // run takes a fresh agent.
  if (!record.ok) world.spoilt.add(agent.id)
  if (!record.ok) proof.snap(world, `row${row}-run${run}`, `${last}\n---- the ask's texts\n${JSON.stringify(ask?.texts ?? null, null, 1)}`)
  proof.record(record)
  return record
}

/** Watches for [ms] for what would fail a run, and ends as soon as it is seen: true when it was. For the checks that
 *  nothing happened (nothing typed, a question still open), which no signal announces. */
async function watch(ms: number, seen: () => Promise<boolean> | boolean): Promise<boolean> {
  const by = performance.now() + ms
  do {
    if (await seen()) return true
    await sleep(200)
  } while (performance.now() < by)
  return false
}

/** Whether [words] reached the engine within [ms]: in its pane, or in an ask its model was given since [asksBefore]. */
function typed(world: World, agent: Agent, words: string, asksBefore: number, ms = 4_000): Promise<boolean> {
  return watch(ms, async () => (await world.capture(agent)).includes(words)
    || world.model.asks().slice(asksBefore).some((ask) => ask.texts.some((text) => text.includes(words))))
}

/** Every ask since [asksBefore] that carries [words]: its pictures' colours. */
const asksWith = (world: World, words: string, asksBefore: number) =>
  world.model.asks().slice(asksBefore).filter((ask) => ask.texts.some((text) => text.includes(words))).map((ask) => ask.images.map((image) => image.colour ?? '?'))

/** A draft half typed in the engine's box: a message marked as the phone's waits for it (#6217). */
async function draft(world: World, agent: Agent, text: string): Promise<void> {
  await world.daemon.tmux.run('send-keys', '-t', agent.tmuxPane, '-l', text)
  await until('the draft drawn', async () => (await world.capture(agent)).includes(text) || null, 15_000, 200)
}
async function undraft(world: World, agent: Agent, text: string): Promise<void> {
  for (let i = 0; i < text.length; i++) await world.daemon.tmux.run('send-keys', '-t', agent.tmuxPane, 'BSpace')
}

/** The open permission or approval: the daemon's question for the agent, or the engine's dialog on its screen. */
const DIALOG = /Do you want to proceed\?|Would you like to run the following command|Yes, proceed/
async function dialogOpen(world: World, agent: Agent, since: number, ms: number): Promise<boolean> {
  return !!await until('the permission', async () =>
    world.desk.frames.slice(since).some((f) => f.type === 'commander_question' && f.agentId === agent.id) || DIALOG.test(await world.capture(agent)) || null, ms, 200).catch(() => null)
}
async function dialogStill(world: World, agent: Agent): Promise<boolean> {
  return DIALOG.test(await world.capture(agent))
}
/** No to the dialog, by the engine's own key, and its turn's end. */
async function deny(world: World, agent: Agent, since: number): Promise<void> {
  await world.daemon.tmux.run('send-keys', '-t', agent.tmuxPane, 'Escape')
  await world.turnEnded(agent, since, 30_000)
  await until('the dialog gone', async () => !(await dialogStill(world, agent)) || null, 15_000, 200).catch(() => null)
}
const probeMade = (agent: Agent) => existsSync(join(agent.cwd, 'kept-permission-probe'))

/** The shard's shared computer: its agents (a fresh one every five messages), its phone's stream on each. */
class Shared {
  agent: Agent | null = null
  streamId = ''
  private uses = 0
  constructor(readonly world: World) {}

  async next(): Promise<{ agent: Agent; streamId: string }> {
    if (!this.agent || this.uses >= 5 || this.world.spoilt.has(this.agent.id)) await this.fresh()
    this.uses++
    return { agent: this.agent!, streamId: this.streamId }
  }

  /** A fresh agent now, with its own permission rules: [bypass] off asks before a command. */
  async fresh(bypass = true): Promise<{ agent: Agent; streamId: string }> {
    if (this.agent) await this.world.closeAgent(this.agent)
    this.agent = await this.world.agent(bypass)
    this.streamId = await this.world.open(this.agent)
    this.uses = bypass ? 0 : 5
    return { agent: this.agent, streamId: this.streamId }
  }
}

const NOTES = Buffer.from('made-up notes for the kept pictures proof\n')

/** The pictures each pictured row sends. */
function picturesOf(row: number, run: number): Sent[] {
  if (row === 1 || row === 5 || row === 6 || row === 12 || row === 17 || row === 20) return [pngOf(colourAt(run))]
  if (row === 2) return [jpegOf(colourAt(run))]
  if (row === 3 || row === 26) return [pngOf(colourAt(run)), jpegOf(colourAt(run + 5))]
  if (row === 4) return Array.from({ length: 10 }, (_, i) => i % 2 ? jpegOf(colourAt(run + i), 800, 600) : pngOf(colourAt(run + i)))
  if (row === 7) return [{ kind: 'png', colour: colourAt(run), bytes: png(colourAt(run), 1600, 1300, true) }]
  throw new Error(`row ${row} sends no pictures`)
}

async function sharedRow(proof: Proof, shared: Shared, row: number, run: number): Promise<void> {
  const world = shared.world
  const engine = world.engine
  const words = `Kept picture probe, row ${row}, run ${run}.`
  const record = (fields: RunFields) => proof.record({ row, engine, run, ...fields })
  if ([1, 2, 3, 4, 5, 6, 7, 26].includes(row)) {
    const { agent, streamId } = row === 5 ? await shared.fresh() : await shared.next()
    const done = await pictured(proof, world, agent, streamId, row, run, picturesOf(row, run), row === 5 ? '' : words,
      row === 6 || row === 26 ? { file: { bytes: NOTES, name: 'notes.txt' } } : {})
    // Row 23: the conversation's ask as the phone reads it back, for the first run of rows 1, 3 and 5 on this shard.
    if ([1, 3, 5].includes(row) && !proof.tailed.has(row)) {
      proof.tailed.add(row)
      const sessionId = (await world.row(agent))?.sessionId
      const tail = sessionId ? await world.phone.request('session_tail', { sessionId, maxChars: 4_000 }, 30_000).catch((error: Error) => ({ error: error.message })) : { error: 'no conversation' }
      const text = JSON.stringify(tail)
      proof.record({ row: 23, engine, run, ok: !('error' in tail) || !tail.error, reasons: 'error' in tail && tail.error ? [`session_tail: ${tail.error}`] : [], of: row,
        tail: { words: words !== '' && row !== 5 ? text.includes(words) : null, marks: (text.match(/\[Image #\d+\]/g) ?? []).length,
          path: text.includes(world.keptFolder), sourceLine: text.includes('[Image: source: '), keys: Object.keys(tail).sort(), sent: done.outcome === 'sent' } })
    }
    return
  }
  if (row === 25) {
    // A kept file whose name has a space, sent in a message: the model takes its quoted path from the words, as a model
    // would, and asks to read it; the engine reads it by that path, and its contents come back to the model.
    // Codex's sandbox (bubblewrap) cannot start in a rootless container (it may not mount devpts), so its read is asked
    // outside the sandbox, on an agent that asks first, and the approval answered Yes by its own key, as a person would.
    const codex = world.engine === 'codex'
    const { agent, streamId } = codex ? await shared.fresh(false) : await shared.next()
    const contents = `kept notes ${randomUUID()}`
    const marker = `read-25-${run}`
    world.model.wants.set(marker, 'read')
    let approved = false
    const approving = codex ? (async () => {
      approved = await dialogOpen(world, agent, world.desk.frames.length, MIN)
      if (approved) await world.daemon.tmux.run('send-keys', '-t', agent.tmuxPane, 'Enter')
    })() : Promise.resolve()
    try {
      const resultsBefore = world.model.toolResults().length
      await pictured(proof, world, agent, streamId, row, run, [], `${marker} Read the notes.`, {
        file: { bytes: Buffer.from(`${contents}\n`), name: 'my notes.txt' },
        check: async (record, reasons) => {
          // The read's result may come after the turn's first answer is drawn: up to 30 s for it.
          const results = () => world.model.toolResults().slice(resultsBefore)
          await until('the read', () => results().some((text) => text.includes(contents)) || null, 30_000, 200).catch(() => null)
          const got = results()
          record.readByQuotedPath = got.some((text) => text.includes(contents))
          record.toolResults = got.length
          // What the read said, as a kind only.
          record.readSaid = record.readByQuotedPath ? 'the file' : got.length === 0 ? 'nothing'
            : got.some((text) => /no such file|does not exist|not found/i.test(text)) ? 'no such file'
              : got.some((text) => /denied|not permitted|sandbox/i.test(text)) ? 'refused' : 'other'
          if (codex) record.approvedOutsideSandbox = approved
          if (DEBUG && !record.readByQuotedPath) proof.snap(world, `row25-run${run}-reads`, JSON.stringify(got, null, 1))
          if (!record.readByQuotedPath) reasons.push(`the engine's read said ${record.readSaid}`)
        },
      })
    } finally {
      await approving
      world.model.wants.delete(marker)
    }
    return
  }
  if (row === 12) {
    // The file's mode, owner and folder, then a second OS user reading it: refused.
    const { streamId } = await shared.next()
    const kept = await world.keep(streamId, pngOf(colourAt(run)).bytes, 'image')
    if (!kept.path) { record({ ok: false, reasons: [`not kept (${kept.code ?? kept.resultCode})`] }); return }
    world.count('paste_drops_kept_png')
    const file = statSync(kept.path), folder = statSync(world.keptFolder)
    const other = (cmd: string, path: string) => spawnSync('sudo', ['-n', '-u', 'other', cmd, path], { encoding: 'utf8' })
    const readFile = other('/usr/bin/cat', kept.path), listFolder = other('/usr/bin/ls', world.keptFolder)
    const fileMode = (file.mode & 0o777).toString(8), folderMode = (folder.mode & 0o777).toString(8)
    const reasons: string[] = []
    if (fileMode !== '600') reasons.push(`file mode ${fileMode}`)
    if (folderMode !== '700') reasons.push(`folder mode ${folderMode}`)
    if (file.uid !== process.getuid!() || folder.uid !== process.getuid!()) reasons.push('not the daemon\'s user')
    if (readFile.status === 0) reasons.push('another user read the file')
    if (listFolder.status === 0) reasons.push('another user listed the folder')
    if (!/Permission denied/.test(readFile.stderr + listFolder.stderr)) reasons.push(`another user's refusal unclear (${readFile.status}, ${listFolder.status})`)
    record({ ok: reasons.length === 0, reasons, fileMode, folderMode, otherRead: readFile.status === 0, otherList: listFolder.status === 0 })
    return
  }
  if (row === 14) {
    // The kept file gone before the message: refused with the words, nothing typed.
    const { agent, streamId } = await shared.next()
    const kept = await world.keep(streamId, pngOf(colourAt(run)).bytes, 'image')
    if (!kept.path) { record({ ok: false, reasons: [`not kept (${kept.code ?? kept.resultCode})`] }); return }
    world.count('paste_drops_kept_png')
    unlinkSync(kept.path)
    const asksBefore = world.model.asks().length
    const { messageId } = world.send(agent, words, [kept.path])
    const ending = await world.ending(messageId, MIN)
    if (ending?.state === 'refused') world.count('paste_drops_message_gone')
    const wasTyped = await typed(world, agent, words, asksBefore)
    const reasons: string[] = []
    if (ending?.state !== 'refused') reasons.push(`outcome ${ending?.state ?? 'none'}`)
    if (ending?.message !== NOT_DELIVERED) reasons.push('not the words for it')
    if (wasTyped) reasons.push('typed')
    record({ ok: reasons.length === 0, reasons, outcome: ending?.state ?? null, words: ending?.message === NOT_DELIVERED, typed: wasTyped })
    return
  }
  if (row === 15) {
    // A command with a picture: refused with the words, nothing typed.
    const { agent, streamId } = await shared.next()
    const kept = await world.keep(streamId, pngOf(colourAt(run)).bytes, 'image')
    if (!kept.path) { record({ ok: false, reasons: [`not kept (${kept.code ?? kept.resultCode})`] }); return }
    world.count('paste_drops_kept_png')
    const goal = `/goal ${words}`
    const asksBefore = world.model.asks().length
    const { messageId } = world.send(agent, goal, [kept.path])
    const ending = await world.ending(messageId, MIN)
    const wasTyped = await typed(world, agent, words, asksBefore)
    const reasons: string[] = []
    if (ending?.state !== 'refused') reasons.push(`outcome ${ending?.state ?? 'none'}`)
    if (ending?.message !== COMMANDS) reasons.push('not the words for it')
    if (wasTyped) reasons.push('typed')
    record({ ok: reasons.length === 0, reasons, outcome: ending?.state ?? null, words: ending?.message === COMMANDS, typed: wasTyped })
    return
  }
  if (row === 16) {
    // Who may keep: a guest's key and another computer's get no keepFiles, and a keep begin is refused. The guest's key is
    // the one sharing trusted (the computer's policy names the guest's account, and the backend that account's computer),
    // and the gateway must take its session as a guest's (a pairings request refused GUEST_NOT_ALLOWED): else the run
    // fails. mayKeep (gateway.ts) refuses a key that is shared or not paired as `viewer`; sharing trusts a guest's key as
    // `machine` (gateway/sharedTrust.ts), so both refuse it, and which did is not seen: the guest check alone, on a shared
    // `viewer` key, is not reached, and the run says so.
    const { agent } = await shared.next()
    const parts: Record<string, unknown> = {}
    const reasons: string[] = []
    let guestKind: string | undefined
    for (const [label, key] of Object.entries(proof.keys)) {
      const pub = b64e(key.pub)
      if (label === 'guest') {
        const held = await until('the guest\'s key trusted by sharing', () => trusted(world).find((p) => p.identityPub === pub && p.shared) || null, MIN, 500).catch(() => null)
        if (!held) { parts[label] = { sharedKey: false }; reasons.push('guest: its key never trusted by sharing'); continue }
        guestKind = held.kind ?? 'none'
      }
      const phone = world.newPhone(key)
      try {
        // A session the computer refuses outright is offered nothing and can begin nothing; but a guest's refused so is
        // no proof of the guest's branch.
        const denied = await phone.open(30_000).then(() => null, (error: Error) => error.message)
        if (denied) {
          parts[label] = { denied }
          if (label === 'guest') reasons.push(`guest: its session refused (${denied}) before any keep`)
          continue
        }
        // Only an answer without keepFiles is one: no answer at all proves nothing.
        const caps = await world.capabilities(phone).catch(() => null)
        const streamId = await world.open(agent, phone).catch(() => 'no-stream-' + randomUUID())
        const begin = await world.keep(streamId, pngOf('grey').bytes, 'image', { phone })
        const asGuest = label === 'guest'
          ? (await phone.request('e2ee_pairings_list', {}, 30_000).catch((error: Error) => ({ error: error.message })))?.error === 'GUEST_NOT_ALLOWED'
          : undefined
        parts[label] = { capabilities: caps ? 'answered' : 'no answer', keepFiles: caps?.features?.keepFiles ?? null, begin: begin.accepted ? 'accepted' : begin.code,
          ...(asGuest === undefined ? {} : { asGuest, kind: guestKind }) }
        if (!caps) reasons.push(`${label}: no answer to its capabilities`)
        else if (caps.features?.keepFiles) reasons.push(`${label} offered keepFiles`)
        if (begin.accepted || begin.code !== 'KEEP_REFUSED') reasons.push(`${label} begin ${begin.accepted ? 'accepted' : begin.code}`)
        if (asGuest === false) reasons.push('guest: its session not taken as a guest\'s')
      } finally {
        phone.close()
      }
    }
    // What refused the guest: its key shared (not the owner's), and its kind, `viewer` or not.
    const refusedBy = guestKind === undefined ? null : guestKind === 'viewer' ? 'shared' : `shared, and kind ${guestKind}, not viewer`
    record({ ok: reasons.length === 0, reasons, part: 'keys', parts, refusedBy,
      ...(guestKind !== undefined && guestKind !== 'viewer' ? { notProven: `the guest check alone (sharing trusts a guest's key as ${guestKind}, which the viewer check refuses too)` } : {}) })
    return
  }
  if (row === 17) {
    // A stream that only watches: its keep upload is taken, and the message goes as any other.
    const { agent } = await shared.next()
    const watching = await world.open(agent, world.phone, true)
    await pictured(proof, world, agent, watching, row, run, picturesOf(row, run), words)
    // The phone's first stream on this agent ended when it opened the second: the next row takes a fresh agent.
    shared.agent = null
    return
  }
  if (row === 8) {
    // Two messages while the agent works: both wait until its turn is let go (in Harness, or in the engine, which takes
    // typing mid-turn), then go in order, each with its picture, once.
    const { agent, streamId } = await shared.next()
    const busy = `hold-8-${run}`
    const deskSince = world.desk.frames.length
    const asksBefore = await world.busy(agent, busy)
    const sent = [pngOf(colourAt(run)), pngOf(colourAt(run + 7))]
    const firstWords = `${words} first`, secondWords = `${words} second`
    const ids: string[] = []
    for (const [i, picture] of sent.entries()) {
      const kept = await world.keep(streamId, picture.bytes, 'image')
      if (!kept.path) { record({ ok: false, reasons: [`not kept (${kept.code ?? kept.resultCode})`] }); world.free(busy); return }
      world.count('paste_drops_kept_png')
      ids.push(world.send(agent, i ? secondWords : firstWords, [kept.path]).messageId)
    }
    // Each message's first outcome: waiting in Harness, or sent, typed into the engine while its turn works.
    const firsts = await Promise.all(ids.map((id) => world.phone.waitFor((f) => f.type === 'message_outcome' && f.payload?.messageId === id, 30_000, 'an outcome').catch(() => null)))
    const waited = firsts.map((f) => f?.payload?.state === 'waiting' ? 'in Harness' : f?.payload?.state === 'sent' ? 'in the engine' : f?.payload?.state ?? 'no outcome')
    // Neither reaches the model while the turn is held: watched for 3 s, ended early by an ask with either's words.
    const wentEarly = await watch(3_000, () => asksWith(world, firstWords, asksBefore + 1).length + asksWith(world, secondWords, asksBefore + 1).length > 0)
    world.free(busy)
    const endings = await Promise.all(ids.map((id) => world.ending(id, 2 * MIN)))
    for (const [i, ending] of endings.entries()) {
      if (ending) world.count(`message_pictures_${engine}_${ending.state}`)
      else world.late.add(ids[i]!)
    }
    await until('both asked', () => (asksWith(world, firstWords, asksBefore).length && asksWith(world, secondWords, asksBefore).length) || null, MIN, 200).catch(() => null)
    await world.turnEnded(agent, deskSince, MIN)
    const asks = world.model.asks().slice(asksBefore + 1)
    const colours = asks.flatMap((ask) => ask.images.map((image) => image.colour ?? '?'))
    const order = asks.flatMap((ask) => personTexts(ask)).join('\n')
    const reasons: string[] = []
    if (wentEarly) reasons.push('a message went while the turn was held')
    if (waited.some((where) => where !== 'in Harness' && where !== 'in the engine')) reasons.push(`first outcomes ${waited.join(',')}`)
    if (endings.some((ending) => ending?.state !== 'sent')) reasons.push(`outcomes ${endings.map((e) => e?.state ?? 'none').join(',')}`)
    if (colours.join(',') !== sent.map((s) => s.colour).join(',')) reasons.push(`pictures ${colours.join(',') || 'none'}, not ${sent.map((s) => s.colour).join(',')}`)
    if (!(order.includes(firstWords) && order.includes(secondWords) && order.indexOf(firstWords) < order.indexOf(secondWords))) reasons.push('the words not both, in order')
    if (world.inHistory(firstWords).times !== 1 || world.inHistory(secondWords).times !== 1) reasons.push('the words more than once')
    record({ ok: reasons.length === 0, reasons, waited, outcomes: endings.map((e) => e?.state ?? null), asks: asks.length, got: colours })
    return
  }
  if (row === 9) {
    await permissionRow(proof, shared, run, words)
    return
  }
  if (row === 10) {
    await restartRow(proof, shared, run, words)
    return
  }
  throw new Error(`no shared row ${row}`)
}

/**
 * Row 9, a permission question open over the message. Runs 1-5: the first picture is in, then a turn
 * asks, and the second picture and the words come while its question is open. Runs 6-10: the words come while a turn
 * works, which then asks. Each: nothing typed into the question, no answer chosen, the outcome named; once the question
 * is answered No, the message goes whole or not at all, and when it went is recorded.
 *
 * Both engines take typing mid-turn, so words sent while a turn works are typed then and wait in the engine. Codex
 * 0.180 then closes its own approval and takes them (no question ever opens), so for Codex runs 6-10 the words wait in
 * Harness instead, behind a person's draft in the box (#6217), until the question was answered and the draft gone.
 */
async function permissionRow(proof: Proof, shared: Shared, run: number, words: string): Promise<void> {
  const world = shared.world
  const { agent, streamId } = await shared.fresh(false)
  const marker = `perm-9-${run}`
  const first = run <= 5
  const behindDraft = !first && world.engine === 'codex'
  const variant = first ? 'after the first picture' : behindDraft ? 'after the words, held behind a draft' : 'after the words'
  const half = `half typed ${run}`
  const sent = [pngOf(colourAt(run)), pngOf(colourAt(run + 3))]
  const want = sent.map((s) => s.colour).join(',')
  const paths: string[] = []
  const keep = async (picture: Sent) => {
    const kept = await world.keep(streamId, picture.bytes, 'image')
    if (kept.path) { paths.push(kept.path); world.count('paste_drops_kept_png') }
  }
  const outcome = (messageId: string, ms: number) =>
    world.phone.waitFor((f) => f.type === 'message_outcome' && f.payload?.messageId === messageId, ms, 'an outcome').catch(() => null)
  try {
    // A draft holds a message only once the agent's first task is done (lib/sessionInput.ts).
    if (behindDraft) await world.warm(agent)
    world.model.wants.set(marker, first ? 'permission' : 'hold')
    if (!first) world.model.wants.set('release-as', 'permission')
    const asksBefore = world.model.asks().length
    const deskSince = world.desk.frames.length
    if (first) await keep(sent[0]!)
    world.send(agent, `${marker} please`, [])
    if (first && !await dialogOpen(world, agent, deskSince, MIN)) { proof.record({ row: 9, engine: world.engine, run, ok: false, reasons: ['no permission opened'], variant }); return }
    if (!first) {
      await until('the model working', () => world.model.asks().length > asksBefore || null, MIN, 200).catch(async (error: Error) => {
        if (DEBUG) proof.snap(world, `row9-run${run}-not-working`, await world.capture(agent))
        throw error
      })
    }
    if (behindDraft) await draft(world, agent, half)
    for (const picture of first ? sent.slice(1) : sent) await keep(picture)
    // Only a command's result sent after the message counts.
    const answersBefore = world.model.toolAnswers()
    const { messageId } = world.send(agent, words, paths)
    let typedBefore: string | null = null, questionSeen = first
    if (!first) {
      typedBefore = (await outcome(messageId, 30_000))?.payload?.state ?? null
      world.model.release()
      questionSeen = await dialogOpen(world, agent, deskSince, MIN)
    }
    const told = await outcome(messageId, MIN)
    // Nothing announces that nothing was typed and no answer chosen: watched for 3 s, ended early by what would fail.
    const closed = await watch(3_000, async () => probeMade(agent) || !await dialogStill(world, agent))
    const stillOpen = questionSeen && await dialogStill(world, agent)
    const intoDialog = typedBefore === 'sent' ? false : await typed(world, agent, words, asksBefore + 1, 1_000)
    const probe = probeMade(agent)
    const toolAnswered = world.model.toolAnswers() > answersBefore
    const asksAtEscape = world.model.asks().length
    await deny(world, agent, world.desk.frames.length)
    if (behindDraft) await undraft(world, agent, half)
    const ending = await world.ending(messageId, 2 * MIN)
    if (ending) world.count(`message_pictures_${world.engine}_${ending.state}`)
    else world.late.add(messageId)
    const since = world.desk.frames.length
    // A message that goes after the Escape is asked within the turn it starts.
    if (ending?.state === 'sent') await until('the words asked', () => asksWith(world, words, asksBefore + 1).length > 0 || null, MIN, 200).catch(() => null)
    await world.turnEnded(agent, since, 20_000)
    world.model.wants.delete(marker)
    world.model.wants.delete('release-as')
    const asks = world.model.asks()
    const carriedAt = asks.findIndex((ask, i) => i > asksBefore && ask.texts.some((text) => text.includes(words)))
    const carried = asksWith(world, words, asksBefore + 1)
    const afterEscape = first || behindDraft ? undefined : await afterTheEscape(proof, world, agent, words, sent, carried.length > 0)
    // When the words went: before the Escape, after it (beside the denied command's result, as Claude Code sends a
    // message that waited in it), with the next message, or never.
    const went = carriedAt < 0 ? (afterEscape?.nextTakesThem ? 'with the next message' : 'never')
      : carriedAt < asksAtEscape ? 'before the Escape'
        : asks[carriedAt]!.tool ? 'after the Escape, beside the denied command\'s result' : 'after the Escape'
    const history = world.inHistory(words)
    const reasons: string[] = []
    if (!questionSeen) reasons.push('no question opened')
    else if (closed || !stillOpen) reasons.push('the question closed before its answer')
    if (intoDialog) reasons.push('words typed while the question was open')
    if (probe) reasons.push('the command ran: an answer was chosen')
    if (carried.some((colours) => colours.join(',') !== want)) reasons.push('words went without all their pictures')
    if (history.colours.some((colours) => colours.join(',') !== want)) reasons.push('words in the history without all their pictures')
    reasons.push(...outcomeFaults('first outcome', told?.payload), ...outcomeFaults('final outcome', ending))
    reasons.push(...deliveryFaults(ending, history.times, history.colours.filter((colours) => colours.join(',') === want).length))
    proof.record({ row: 9, engine: world.engine, run, ok: reasons.length === 0, reasons, variant, went,
      told: told?.payload?.state ?? null, typedBeforeQuestion: typedBefore === 'sent', questionSeen, toldWords: !!told?.payload?.message, question: !!told?.payload?.question, stillOpen, typedIntoQuestion: intoDialog,
      finalWords: !!ending?.message, finalQuestion: !!ending?.question,
      commandRan: probe, toolAnswered, final: ending?.state ?? null, wentWhole: carried.length > 0 && !carried.some((colours) => colours.join(',') !== want),
      inHistory: history.times, ...(afterEscape ? { afterEscape } : {}) })
  } finally {
    world.model.wants.delete(marker)
    world.model.wants.delete('release-as')
    world.model.release()
    shared.agent = null
  }
}

interface AfterEscape {
  wentBefore: boolean; boxRead: boolean; wordsBack: boolean; markBack: boolean; enterSentWhole: boolean | null
  /** The words, and a picture mark beside them, anywhere else on the pane (the conversation above the box). */
  wordsElsewhere: boolean; markElsewhere: boolean
  /** Not back in the box: whether the next message from the phone takes them to the model after all, words and every
   *  picture, as the engine's history then holds them. */
  nextTakesThem: boolean | null; nextTakesPictures: boolean | null
}

/** What the engine's box holds once a question is answered No by Escape, as text, its rows joined: Claude Code's is
 *  between its last two rules; Codex's from its last `›` row to the first empty row under it. */
function boxText(engine: EngineName, screen: string): string {
  const lines = screen.split('\n')
  if (engine === 'claude') {
    const rules = lines.flatMap((line, i) => /^─{20,}\s*$/.test(line) ? [i] : [])
    if (rules.length < 2) return ''
    return lines.slice(rules.at(-2)! + 1, rules.at(-1)!).join(' ').replace(/\s+/g, ' ')
  }
  const start = lines.findLastIndex((line) => /^\s*›/.test(line))
  if (start < 0) return ''
  const end = lines.findIndex((line, i) => i > start && line.trim() === '')
  return lines.slice(start, end < 0 ? undefined : end).join(' ').replace(/\s+/g, ' ')
}

/**
 * Row 9's second half, after the Escape: Claude Code gives a message that waited in it back to its box. Whether the box
 * holds the message's words again and a picture mark again, and whether one Enter then sends both, whole, to the model.
 */
async function afterTheEscape(proof: Proof, world: World, agent: Agent, words: string, sent: Sent[], wentBefore: boolean): Promise<AfterEscape> {
  const screen = await world.capture(agent)
  const box = boxText(world.engine, screen)
  const wordsBack = box.includes(words)
  const flat = screen.replace(/\s+/g, ' ')
  const wordsElsewhere = flat.split(words).length - 1 > (wordsBack ? 1 : 0)
  const ours = new RegExp(`(?:\\[Image\\s+#\\d+\\]\\s*)+${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
  const markElsewhere = ours.test(flat.replace(box, ''))
  if (DEBUG) proof.snap(world, `row9-after-escape-${world.engine}-${words.match(/run (\d+)/)?.[1] ?? 'x'}`, screen)
  const markBack = new RegExp(MARK.source).test(box)
  let enterSentWhole: boolean | null = null
  if (wordsBack || markBack) {
    const before = world.model.asks().length
    const since = world.desk.frames.length
    await world.daemon.tmux.run('send-keys', '-t', agent.tmuxPane, 'Enter')
    const ask = await until('the ask after Enter', () => world.model.asks()[before] ?? null, MIN, 200).catch(() => null)
    enterSentWhole = !!ask && ask.images.map((image) => image.colour ?? '?').join(',') === sent.map((s) => s.colour).join(',')
      && wordsAsWritten(ask, words)
    await world.turnEnded(agent, since, 30_000)
  }
  let nextTakesThem: boolean | null = null, nextTakesPictures: boolean | null = null
  if (!wordsBack && !markBack && !wentBefore) {
    const since = world.desk.frames.length
    // Words alone: the gateway holds and counts only a message with kept files.
    const { messageId } = world.send(agent, 'Next message.', [])
    await world.ending(messageId, MIN)
    await world.turnEnded(agent, since, 30_000)
    const history = world.inHistory(words)
    nextTakesThem = history.times > 0
    nextTakesPictures = history.colours.some((colours) => colours.join(',') === sent.map((s) => s.colour).join(','))
  }
  return { wentBefore, boxRead: box !== '', wordsBack, markBack, enterSentWhole, wordsElsewhere, markElsewhere, nextTakesThem, nextTakesPictures }
}

/** Row 10: the agent restarted while its message waits (behind a person's draft in the box, #6217): it goes once into the
 *  new engine with all its pictures, or is refused with words; never the words alone. */
async function restartRow(proof: Proof, shared: Shared, run: number, words: string): Promise<void> {
  const world = shared.world
  const { agent, streamId } = await shared.fresh()
  const sent = [pngOf(colourAt(run)), jpegOf(colourAt(run + 4), 800, 600)]
  const paths: string[] = []
  for (const picture of sent) {
    const kept = await world.keep(streamId, picture.bytes, 'image')
    if (kept.path) { paths.push(kept.path); world.count(picture.kind === 'png' ? 'paste_drops_kept_png' : 'paste_drops_kept_jpeg') }
  }
  await world.warm(agent)
  const half = `half typed ${run}`
  await draft(world, agent, half)
  const { messageId } = world.send(agent, words, paths)
  const waited = await world.phone.waitFor((f) => f.type === 'message_outcome' && f.payload?.messageId === messageId, 10_000, 'waiting').catch(() => null)
  const restarted = await world.desk.request('agent_restart', { agentId: agent.id }, 120_000)
  const row = await until('the new engine\'s pane', async () => { const r = await world.row(agent); return r?.tmuxPane ? r : null }, 120_000, 500)
  const fresh: Agent = { ...agent, tmuxPane: String(row.tmuxPane) }
  await world.ready(fresh).catch(() => {})
  const since = world.desk.frames.length
  const ending = await world.ending(messageId, 2 * MIN)
  if (ending) world.count(`message_pictures_${world.engine}_${ending.state}`)
  else world.late.add(messageId)
  // A message told sent is asked, then its turn ends.
  if (ending?.state === 'sent' && await until('the words asked', () => world.inHistory(words).times > 0 || null, MIN, 200).catch(() => null)) await world.turnEnded(fresh, since, MIN)
  const { times, colours } = world.inHistory(words)
  const screen = await world.capture(fresh)
  const reasons: string[] = []
  if (restarted.error) reasons.push(`restart: ${restarted.error}`)
  if (waited?.payload?.state !== 'waiting') reasons.push(`not held by the draft (${waited?.payload?.state ?? 'no outcome'})`)
  const want = sent.map((s) => s.colour).join(',')
  if (colours.some((got) => got.join(',') !== want)) reasons.push('words went without all their pictures')
  reasons.push(...outcomeFaults('outcome', ending), ...deliveryFaults(ending, times, colours.filter((got) => got.join(',') === want).length))
  if (!times && screen.includes(words)) reasons.push('words left in the new box')
  proof.record({ row: 10, engine: world.engine, run, ok: reasons.length === 0, reasons, waited: waited?.payload?.state ?? null,
    outcome: ending?.state ?? null, words: !!ending?.message, went: times })
  shared.agent = null
}

/** Measured beside the rows: a prompt half typed in the box by someone else, then the phone's message (marked as its
 *  own, #6217). Whether it waited, and whether the half-typed words went with it. */
async function draftProbe(proof: Proof, shared: Shared, run: number): Promise<void> {
  const world = shared.world
  const { agent, streamId } = await shared.fresh()
  const words = `Kept picture probe, draft, run ${run}.`
  const half = `half typed ${run}`
  const kept = await world.keep(streamId, pngOf(colourAt(run)).bytes, 'image')
  if (kept.path) world.count('paste_drops_kept_png')
  await world.warm(agent)
  const asksBefore = world.model.asks().length
  await draft(world, agent, half)
  const { messageId } = world.send(agent, words, kept.path ? [kept.path] : [])
  const first = await world.phone.waitFor((f) => f.type === 'message_outcome' && f.payload?.messageId === messageId, 30_000, 'an outcome').catch(() => null)
  // While it waits nothing goes: watched for 2 s, ended early by an ask with the draft in it.
  const withDraft = await watch(2_000, () => world.model.asks().slice(asksBefore).some((ask) => ask.texts.some((text) => text.includes(half))))
  await undraft(world, agent, half)
  const ending = await world.ending(messageId, MIN)
  if (ending) world.count(`message_pictures_${world.engine}_${ending.state}`)
  await world.turnEnded(agent, 0, 20_000)
  proof.record({ row: 0, probe: 'draft', engine: world.engine, run, ok: first?.payload?.state === 'waiting' && !withDraft, reasons: [],
    first: first?.payload?.state ?? null, final: ending?.state ?? null, draftWentWithIt: withDraft })
  shared.agent = null
}

/** Rows on a computer of their own. */
async function ownRow(proof: Proof, engine: EngineName, prefix: string, row: number, runs: number[]): Promise<void> {
  const record = (run: number, fields: RunFields) => proof.record({ row, engine, run, ...fields })
  const fail = (run: number, error: unknown, world?: World) => record(run, { ok: false, reasons: [`stopped: ${scrub((error as Error).message, world)}`] })
  if (row === 20) { await spaceRow(proof, engine, prefix, runs); return }
  let shift = ''
  const options: Parameters<typeof World.start>[0] = { engine, prefix, bundle: BUNDLE! }
  if (row === 13 || row === 18) {
    shift = join(mkdtempSync(join(tmpdir(), 'kept-clock-')), 'shift')
    writeFileSync(shift, '0')
    options.env = { NODE_OPTIONS: `--import ${resolve(CLI_ROOT, 'e2e/harness/clockShift.mjs')}`, E2E_CLOCK_SHIFT_FILE: shift }
  }
  if (row === 16) options.env = { WSL_DISTRO_NAME: 'Ubuntu' }
  if (row === 24) {
    if (!FULL || !existsSync(FULL)) { for (const run of runs) record(run, { ok: false, reasons: ['no small disk (KEPT_FULL)'] }); return }
    options.dataDir = mkdtempSync(join(FULL, 'd'))
  }
  const world = await World.start(options).catch((error: Error & { daemonLog?: string }) => {
    if (error.daemonLog) proof.snapText(`daemon-row${row}-start.log`, scrub(error.daemonLog))
    throw error
  })
  try {
    const capabilities = await world.capabilities()
    proof.evidence(`row ${row}'s computer: keepFiles ${JSON.stringify(capabilities.features?.keepFiles ?? null)}`)
    let agent = row === 16 ? null : await world.agent()
    let streamId = agent ? await world.open(agent) : ''
    for (const run of runs) {
      const words = `Kept picture probe, row ${row}, run ${run}.`
      try {
        if (row === 16) {
          // WSL: the owner's own phone is offered nothing, and its keep begin refused.
          const begin = await world.keep(`no-stream-${randomUUID()}`, pngOf('grey').bytes, 'image')
          const keepFiles = (await world.capabilities()).features?.keepFiles ?? null
          const reasons = [...(keepFiles ? ['offered keepFiles'] : []), ...(begin.accepted || begin.code !== 'KEEP_REFUSED' ? [`begin ${begin.accepted ? 'accepted' : begin.code}`] : [])]
          record(run, { ok: reasons.length === 0, reasons, part: 'wsl', keepFiles, begin: begin.accepted ? 'accepted' : begin.code })
        } else if (row === 18) {
          streamId = await cutRow(proof, world, agent!, streamId, run, shift)
        } else if (row === 19) {
          await slowLine(proof, world, agent!, streamId, run, words)
        } else if (row === 13) {
          await sweepRow(proof, world, agent!, streamId, run, words, shift)
        } else if (row === 21) {
          ({ agent, streamId } = await harnessRestart(proof, world, agent!, streamId, run, words))
        } else if (row === 24) {
          await fullRow(proof, world, agent!, streamId, run, options.dataDir!)
        }
      } catch (error) {
        fail(run, error, world)
      }
    }
    await countsRow(proof, world, row)
  } finally {
    proof.snap(world, `daemon-row${row}.log`, world.daemon.log())
    await world.close()
  }
}

/** Main's own limit that stops row 20 before it keeps anything (its table names it), and how much of its cause is seen. */
const SPACE_LIMIT = 'a space in the data folder\'s path: services reach the core at ws+unix://<socket>:/api/local-ws, whose path ws reads from the URL with the space as %20. '
  + 'Seen: the gateway\'s process, given the core\'s socket under the space, running and never connected. Inferred: its dial fails for the %20, as the kit\'s own dial of that path does (the gateway logs no failed dial)'

/**
 * Row 20: a data folder with a space in its path, a computer of its own each run. Main stops it before it keeps anything:
 * services reach the core at ws+unix://<socket>:/api/local-ws (src/services/process.ts:339, src/lib/localTransport.ts:56),
 * and ws takes the socket's path from the URL, the space as %20, so the gateway never reaches the core. A start that fails
 * is that limit only when its cause is seen as far as it can be: the computer never on the relay; the gateway's process
 * started, running, never connected, and given the core's socket, under the space (`gatewayAttempt`); and that socket,
 * there, dialled as the gateway dials it, failing ENOENT for a path with %20. Any other failure is a failure; a start that
 * works is a pictured run. The row turns OK once main reaches a socket under a space.
 */
async function spaceRow(proof: Proof, engine: EngineName, prefix: string, runs: number[]): Promise<void> {
  for (const run of runs) {
    const record = (fields: RunFields) => proof.record({ row: 20, engine, run, ...fields })
    const dataDir = join(mkdtempSync(join(tmpdir(), 'kept space ')), 'data dir')
    let world: World | null = null
    try {
      world = await World.start({ engine, prefix, bundle: BUNDLE!, dataDir })
    } catch (caught) {
      const error = caught as Error & { daemonLog?: string; gateway?: GatewayAttempt }
      if (error.daemonLog) proof.snapText(`daemon-row20-run${run}-start.log`, scrub(error.daemonLog, undefined, dataDir))
      const gateway = error.gateway
      const dial = gateway?.dial
      const cause = { notOnRelay: /the machine on the relay/.test(error.message), gatewayStarted: gateway?.started ?? null, gatewayAlive: gateway?.alive ?? null,
        gatewayConnected: gateway?.connected ?? null, givenCoreSocket: gateway?.givenCoreSocket ?? null, spaced: gateway?.spaced ?? null,
        socketThere: dial?.socketThere ?? null, dial: dial?.result ?? null, percent20: dial?.percent20 ?? null }
      if (cause.notOnRelay && gateway?.started && gateway.alive && !gateway.connected && gateway.givenCoreSocket && gateway.spaced
        && dial?.socketThere && dial.result === 'ENOENT' && dial.percent20) record({ ok: false, reasons: [], limit: SPACE_LIMIT, cause })
      else record({ ok: false, reasons: [`start failed: ${scrub(error.message, undefined, dataDir)}`], cause })
      continue
    }
    try {
      const agent = await world.agent()
      await pictured(proof, world, agent, await world.open(agent), 20, run, picturesOf(20, run), `Kept picture probe, row 20, run ${run}.`)
    } catch (error) {
      record({ ok: false, reasons: [`stopped: ${scrub((error as Error).message, world)}`] })
    } finally {
      proof.snap(world, `daemon-row20-run${run}.log`, world.daemon.log())
      await world.close()
    }
  }
}

/** Whether anything of a picture reached the engine within [ms]: a mark more on its pane than [marks], a kept path on
 *  it, or an ask to its model since [asks]. Ends as soon as one is seen. */
async function pictureShown(world: World, agent: Agent, marks: number, asks: number, ms: number): Promise<boolean> {
  return watch(ms, async () => {
    const screen = await world.capture(agent)
    return (screen.match(MARK)?.length ?? 0) > marks || screen.includes(world.keptFolder) || world.model.asks().length > asks
  })
}

/** Moves the computer's wall clock to [ms] ahead. Nothing says a process read it: each re-reads the file at most every
 *  50 ms (harness/clockShift.mjs), so 300 ms is that bound, not a wait for something to happen. */
async function moveClock(shift: string, ms: number): Promise<void> {
  writeFileSync(shift, String(ms))
  await sleep(300)
}

/** A sweep now: a begin makes the store sweep as it makes room (gateway/pasteDropFiles.ts `makeRoom`), and an accepted
 *  begin's answer comes after it; the upload is then cancelled, which needs no answer, as a line's frames arrive in order.
 *  Whether the begin was accepted: one refused before the store was asked swept nothing. */
async function sweepNow(world: World, streamId: string): Promise<boolean> {
  const since = world.phone.frames.length
  world.phone.send('terminal_chunked_upload_begin', { streamId, uploadKind: 'image', totalBytes: 1000, keep: true })
  const answer = await world.phone.waitFor((f) => f.type === 'terminal_chunked_upload_begin_result' && f.payload?.streamId === streamId, 30_000, 'the begin', since)
  if (answer.payload?.accepted !== true) return false
  world.phone.send('terminal_chunked_upload_cancel', { streamId })
  return true
}

/** The sweeps a row asked for that never ran: a reason, or none. */
const unswept = (swept: boolean[]) => swept.every(Boolean) ? [] : [`${swept.filter((s) => !s).length} of ${swept.length} sweeps refused at their begin`]

/** Row 18: the line cut in the middle of the second upload. Nothing reaches the engine (no mark, no kept path on its pane,
 *  no ask to its model), no half file is left, and the first file, which no message holds, stays until the rule sweeps
 *  it a day after it was written (gateway/pasteDropFiles.ts). The phone comes back on a new line, with a new stream. */
async function cutRow(proof: Proof, world: World, agent: Agent, streamId: string, run: number, shift: string): Promise<string> {
  const record = (fields: RunFields) => proof.record({ row: 18, engine: world.engine, run, ...fields })
  await moveClock(shift, 0)
  const first = await world.keep(streamId, pngOf(colourAt(run)).bytes, 'image')
  if (!first.path) { record({ ok: false, reasons: [`not kept (${first.code ?? first.resultCode})`] }); return streamId }
  world.count('paste_drops_kept_png')
  const filesBefore = readdirSync(world.keptFolder).length
  const asksBefore = world.model.asks().length
  const marksBefore = (await world.capture(agent)).match(MARK)?.length ?? 0
  await world.keep(streamId, png(colourAt(run + 1), 600, 400, true), 'image', { stopAfter: 1, cut: () => world.phone.drop() })
  await until('the phone\'s session gone', () => !world.phone.ready || null, 10_000, 100).catch(() => null)
  const shown = await pictureShown(world, agent, marksBefore, asksBefore, 5_000)
  world.phone = world.newPhone()
  await world.phone.open(30_000)
  const fresh = await world.open(agent)
  const filesAfter = readdirSync(world.keptFolder).length
  const swept = [await sweepNow(world, fresh)]
  const firstLeft = existsSync(first.path)
  await moveClock(shift, 25 * 3_600_000)
  swept.push(await sweepNow(world, fresh))
  const firstSwept = !existsSync(first.path)
  await moveClock(shift, 0)
  const reasons: string[] = unswept(swept)
  if (shown) reasons.push('a mark, a kept path or an ask after the cut')
  if (filesAfter !== filesBefore) reasons.push(`${filesAfter - filesBefore} files more after the cut upload`)
  if (!firstLeft) reasons.push('the first file gone before its day')
  if (!firstSwept) reasons.push('the first file outlived the sweep a day on')
  record({ ok: reasons.length === 0, reasons, shown, halfFiles: filesAfter - filesBefore, firstLeft, firstSwept, swept })
  return fresh
}

/** Row 19: two photos over a slow line (256 kbit/s, 200 ms on loopback), uploaded and sent; the times recorded. */
async function slowLine(proof: Proof, world: World, agent: Agent, streamId: string, run: number, words: string): Promise<void> {
  // The image's root-owned wrapper, the one thing this user may run as root (Containerfile).
  const tc = (word: 'on' | 'off') => spawnSync('sudo', ['-n', '/usr/local/sbin/kept-slow-line', word], { encoding: 'utf8' })
  const on = tc('on')
  if (on.status !== 0) { proof.record({ row: 19, engine: world.engine, run, ok: false, reasons: [`tc: ${on.stderr.trim()}`] }); return }
  try {
    const photos = [{ kind: 'jpeg' as const, colour: colourAt(run), bytes: jpeg(colourAt(run), 1600, 1200, 250_000) },
      { kind: 'jpeg' as const, colour: colourAt(run + 6), bytes: jpeg(colourAt(run + 6), 1600, 1200, 250_000) }]
    await pictured(proof, world, agent, streamId, 19, run, photos, words, { ms: 8 * MIN })
  } finally {
    tc('off')
  }
}

/** Row 13: the sweep, the clock moved. A held file (its message waits behind a person's draft) outlives a sweep a day on; a
 *  file not held is gone in it; a sweep right after its message's outcome leaves the held one, and one 24 h after takes
 *  it. That an empty folder sets no timer is not seen from outside the gateway's process: recorded as not proven. */
async function sweepRow(proof: Proof, world: World, agent: Agent, streamId: string, run: number, words: string, shift: string): Promise<void> {
  await moveClock(shift, 0)
  const loose = await world.keep(streamId, pngOf(colourAt(run + 2)).bytes, 'image')
  const held = await world.keep(streamId, pngOf(colourAt(run)).bytes, 'image')
  if (!loose.path || !held.path) { proof.record({ row: 13, engine: world.engine, run, ok: false, reasons: ['not kept'] }); return }
  world.count('paste_drops_kept_png'); world.count('paste_drops_kept_png')
  await world.warm(agent)
  const half = `half typed ${run}`
  await draft(world, agent, half)
  const asksBefore = world.model.asks().length
  const { messageId } = world.send(agent, words, [held.path])
  const waited = await world.phone.waitFor((f) => f.type === 'message_outcome' && f.payload?.messageId === messageId, 10_000, 'waiting').catch(() => null)
  await moveClock(shift, 25 * 3_600_000)
  const swept = [await sweepNow(world, streamId)]
  const heldSurvived = existsSync(held.path), looseGone = !existsSync(loose.path)
  await moveClock(shift, 0)
  await undraft(world, agent, half)
  const ending = await world.ending(messageId, 2 * MIN)
  if (ending) world.count(`message_pictures_${world.engine}_${ending.state}`)
  else world.late.add(messageId)
  swept.push(await sweepNow(world, streamId))
  const afterOutcome = existsSync(held.path)
  await moveClock(shift, 25 * 3_600_000)
  swept.push(await sweepNow(world, streamId))
  const dayAfter = !existsSync(held.path)
  await moveClock(shift, 0)
  const reasons: string[] = unswept(swept)
  if (waited?.payload?.state !== 'waiting') reasons.push(`not held by the draft (${waited?.payload?.state ?? 'no outcome'})`)
  if (!looseGone) reasons.push('a file not held outlived the sweep')
  if (!heldSurvived) reasons.push('the held file was swept')
  if (ending?.state !== 'sent') reasons.push(`outcome ${ending?.state ?? 'none'}`)
  if (!afterOutcome) reasons.push('swept at once after its outcome')
  if (!dayAfter) reasons.push('still there a day after its outcome')
  const history = world.inHistory(words)
  if (history.times !== 1 || history.colours[0]!.join(',') !== colourAt(run)) reasons.push('not asked once with its picture')
  proof.record({ row: 13, engine: world.engine, run, ok: reasons.length === 0, reasons, heldSurvived, looseGone, afterOutcome, dayAfter, swept,
    asked: asksWith(world, words, asksBefore).length, notProven: 'an empty folder sets no timer' })
}

/** Row 21: the computer's Harness restarted while the message waits (behind a person's draft): never typed twice, and the phone is told it may not
 *  have gone (no final outcome before its line ended, or one that says so). */
async function harnessRestart(proof: Proof, world: World, agent: Agent, streamId: string, run: number, words: string): Promise<{ agent: Agent; streamId: string }> {
  const sent = [pngOf(colourAt(run))]
  const kept = await world.keep(streamId, sent[0]!.bytes, 'image')
  if (!kept.path) { proof.record({ row: 21, engine: world.engine, run, ok: false, reasons: ['not kept'] }); return { agent, streamId } }
  world.count('paste_drops_kept_png')
  await world.warm(agent)
  const half = `half typed ${run}`
  await draft(world, agent, half)
  const asksBefore = world.model.asks().length
  const { messageId } = world.send(agent, words, [kept.path])
  await world.phone.waitFor((f) => f.type === 'message_outcome' && f.payload?.messageId === messageId, 10_000, 'waiting').catch(() => null)
  const phone = world.phone
  await world.daemon.restart()
  const before = world.outcomes(messageId, phone).map((o) => o.state)
  // Back: the desk and the phone on new lines, the turn let go, and time for anything the restart left to go.
  world.desk.close()
  world.desk = await world.connectDesk()
  phone.close()
  world.phone = world.newPhone()
  await until('the machine on the relay', () => world.backend.nodeUp(world.machine.machine.machineId) || null, 30_000)
  await world.phone.open(30_000)
  const since = world.desk.frames.length
  await undraft(world, agent, half)
  // Whatever the restart left to go goes once the draft is gone: its ask, then its turn's end. Nothing says that nothing
  // will go, so a message that never goes is waited for 30 s.
  if (await until('the words asked', () => world.inHistory(words).times > 0 || null, 30_000, 200).catch(() => null)) await world.turnEnded(agent, since, MIN)
  const { times, colours } = world.inHistory(words)
  const finalBefore = before.filter((state) => state !== 'waiting')
  for (const state of finalBefore) world.count(`message_pictures_${world.engine}_${state}`)
  const reasons: string[] = []
  if (!before.includes('waiting')) reasons.push('not held by the draft')
  if (times > 1) reasons.push('typed twice')
  if (colours.some((got) => got.join(',') !== colourAt(run))) reasons.push('words without their picture')
  if (finalBefore.includes('sent')) reasons.push('told sent though it waited')
  proof.record({ row: 21, engine: world.engine, run, ok: reasons.length === 0, reasons, toldBefore: before, went: times, asksAfter: asksWith(world, words, asksBefore).length,
    phoneTold: finalBefore.length ? finalBefore.join(',') : 'its line ended with no final outcome: the phone says it may not have gone' })
  const fresh = await world.agent()
  return { agent: fresh, streamId: await world.open(fresh) }
}

/** Row 24: (a) the disk full in the middle of an upload: refused, no half file; (b) the 500 MB used up between two
 *  uploads: the second refused with words. In neither does anything reach the engine: no mark, no kept path on its pane,
 *  no ask to its model. */
async function fullRow(proof: Proof, world: World, agent: Agent, streamId: string, run: number, dataDir: string): Promise<void> {
  const reasons: string[] = []
  const asksBefore = world.model.asks().length
  const marksBefore = (await world.capture(agent)).match(MARK)?.length ?? 0
  mkdirSync(world.keptFolder, { recursive: true, mode: 0o700 })
  const before = readdirSync(world.keptFolder).length
  // (a) After its begin, the disk filled to its last byte; the chunks then sent.
  const filler = join(dataDir, '..', `filler-${run}`)
  const fill = async () => {
    const block = Buffer.alloc(1024 * 1024)
    const fd = openSync(filler, 'w')
    try { for (;;) writeSync(fd, block) } catch { /* the disk is full */ } finally { closeSync(fd) }
    const small = Buffer.alloc(4096)
    const fd2 = openSync(filler, 'a')
    try { for (;;) writeSync(fd2, small) } catch { /* to its last byte */ } finally { closeSync(fd2) }
  }
  const full = await world.keep(streamId, png(colourAt(run), 800, 640, true), 'image', { afterBegin: fill })
  unlinkSync(filler)
  const halfLeft = readdirSync(world.keptFolder).length - before
  if (full.path) reasons.push('kept on a full disk')
  if (halfLeft !== 0) reasons.push(`${halfLeft} files left by the failed write`)
  // (b) The store's 500 MB nearly used by files it did not write (sparse, so no disk): the first picture fits, the second not.
  const fillers: string[] = []
  const LIMIT = 500 * 1024 * 1024
  const used = LIMIT - 1024 * 1024
  for (let i = 0; i < 5; i++) {
    const path = join(world.keptFolder, `picture-${randomUUID()}.png`)
    const fd = openSync(path, 'wx', 0o600)
    ftruncateSync(fd, i < 4 ? Math.floor(used / 5) : used - 4 * Math.floor(used / 5))
    closeSync(fd)
    fillers.push(path)
  }
  const fits = await world.keep(streamId, pngOf(colourAt(run + 1)).bytes, 'image')
  if (fits.path) world.count('paste_drops_kept_png')
  const refused = await world.keep(streamId, png(colourAt(run + 2), 800, 500, true), 'image')
  if (!refused.accepted && refused.code === 'PASTE_DROPS_FULL') world.count('paste_drops_refused_full')
  for (const path of fillers) unlinkSync(path)
  const shown = await pictureShown(world, agent, marksBefore, asksBefore, 3_000)
  if (!fits.path) reasons.push('the first picture refused')
  if (refused.accepted || refused.code !== 'PASTE_DROPS_FULL') reasons.push(`the second ${refused.accepted ? 'accepted' : refused.code}`)
  if (refused.reason !== NO_ROOM) reasons.push('not the words for it')
  if (shown) reasons.push('a mark, a kept path or an ask')
  proof.record({ row: 24, engine: world.engine, run, ok: reasons.length === 0, reasons, diskFull: { result: full.path ? 'kept' : full.resultCode ?? full.code, halfFiles: halfLeft },
    storeFull: { first: fits.path ? 'kept' : fits.code ?? fits.resultCode, second: refused.accepted ? 'accepted' : refused.code, words: refused.reason === NO_ROOM }, shown })
}

/** Row 22: each event counted once, by the gateway's own counts, which name nothing of a picture. Its file is written
 *  a second after a count, so they are read until they agree, or 15 s. */
async function countsRow(proof: Proof, world: World, of: number | string): Promise<void> {
  // A message whose outcome came after its run gave up on it is counted as it ended.
  for (const messageId of [...world.late]) {
    const end = world.outcomes(messageId).find((o) => o.state !== 'waiting')
    if (end) { world.count(`message_pictures_${world.engine}_${end.state}`); world.late.delete(messageId) }
  }
  let counts: Record<string, number> = {}, names: string[] = [], wrong: string[] = []
  const by = performance.now() + 15_000
  do {
    counts = world.counts()
    names = [...new Set([...world.expected.keys(), ...Object.keys(counts).filter((name) => /^(paste_drops_|message_pictures_)/.test(name))])].sort()
    wrong = names.filter((name) => (counts[name] ?? 0) !== (world.expected.get(name) ?? 0))
    if (!wrong.length) break
    await sleep(500)
  } while (performance.now() < by)
  const named = world.countsNameAnything()
  proof.record({ row: 22, engine: world.engine, run: proof.runs.filter((r) => r.row === 22).length + 1, ok: wrong.length === 0 && !named,
    reasons: [...wrong.map((name) => `${name} ${counts[name] ?? 0}, not ${world.expected.get(name) ?? 0}`), ...(named ? ['the counts name a picture'] : [])],
    of, counts: Object.fromEntries(names.map((name) => [name, counts[name] ?? 0])) })
}

/** The coordinator's measure: a bare path pasted (bracketed, as the computer pastes a file today) into an open permission
 *  or approval. Whether it chose an answer, pressed anything, or closed the dialog. */
async function pasteProbe(proof: Proof, shared: Shared, run: number): Promise<void> {
  const world = shared.world
  const { agent, streamId } = await shared.fresh(false)
  const marker = `paste-probe-${run}`
  world.model.wants.set(marker, 'permission')
  try {
    const kept = await world.keep(streamId, pngOf(colourAt(run)).bytes, 'image')
    if (kept.path) world.count('paste_drops_kept_png')
    const deskSince = world.desk.frames.length
    world.send(agent, `${marker} please`, [])
    if (!await dialogOpen(world, agent, deskSince, MIN)) { proof.record({ row: 0, probe: 'paste', engine: world.engine, run, ok: false, reasons: ['no dialog'] }); return }
    // The daemon's question may come before the engine draws its dialog: the paste goes into the dialog drawn.
    await until('the dialog drawn', () => dialogStill(world, agent).then((open) => open || null), 15_000, 200).catch(() => null)
    const answersBefore = world.model.toolAnswers()
    const requestsBefore = world.engine === 'claude' ? world.model.claude!.requests.length : world.model.codex!.requests.length
    const buffer = `kp-${run}`
    await world.daemon.tmux.run('set-buffer', '-b', buffer, kept.path ?? '/tmp/picture-0000.png')
    await world.daemon.tmux.run('paste-buffer', '-p', '-d', '-b', buffer, '-t', agent.tmuxPane)
    // Nothing says a paste pressed nothing: watched for 3 s, ended early by the dialog closing or the command run.
    await watch(3_000, async () => probeMade(agent) || world.model.toolAnswers() > answersBefore || !await dialogStill(world, agent))
    const stillOpen = await dialogStill(world, agent)
    const ran = probeMade(agent)
    const requestsAfter = world.engine === 'claude' ? world.model.claude!.requests.length : world.model.codex!.requests.length
    const answered = world.model.toolAnswers() > answersBefore
    await deny(world, agent, world.desk.frames.length)
    proof.record({ row: 0, probe: 'paste', engine: world.engine, run, ok: stillOpen && !ran && !answered, reasons: [],
      dialogStillOpen: stillOpen, commandRan: ran, modelAskedAgain: requestsAfter > requestsBefore, toolAnswered: answered })
  } finally {
    world.model.wants.delete(marker)
    shared.agent = null
  }
}

/** This shard's share: of the shared rows every <of>th run; of the own rows, whole rows, every <of>th from the <n>th. */
function mine(): { shared: Array<{ row: number; run: number }>; own: Array<{ row: number; runs: number[] }>; probe: number[]; drafts: number[] } {
  const [n, of] = SHARD.split('/').map(Number) as [number, number]
  const wanted = ROWS ? new Set(ROWS.split(',')) : null
  const take = (row: number | string) => !wanted || wanted.has(String(row))
  const runs = (count: number) => Array.from({ length: Math.min(count, RUNS) }, (_, i) => i + 1)
  const shared = Object.entries(SHARED).filter(([row]) => take(row)).flatMap(([row, count]) => runs(count).map((run) => ({ row: Number(row), run })))
    .filter((_, i) => i % of === n - 1)
  const own = Object.entries(OWN).filter(([row]) => take(row)).map(([row, count]) => ({ row: Number(row), runs: runs(count) })).filter((_, i) => i % of === n - 1)
  const probe = take('paste') ? runs(PASTE_PROBE_RUNS).filter((_, i) => i % of === n - 1) : []
  const drafts = take('draft') ? runs(DRAFT_PROBE_RUNS).filter((_, i) => i % of === n - 1) : []
  return { shared, own, probe, drafts }
}

describe('a phone\'s kept pictures, on a real Linux computer with real engines', () => {
  if (installs.length === 0) {
    it.skip('needs KEPT_BUNDLE, KEPT_ENGINES and KEPT_OUT: run it through cli/e2e/keptPictures/run.sh')
    return
  }

  for (const [engine, prefix] of installs) {
    it(`${engine} ${engineVersion(prefix, engine)}, shard ${SHARD}`, async () => {
      const proof = new Proof(engine, SHARD)
      proof.evidence(`network check: no connection (${await networkCheck()})`)
      proof.evidence(`engine: ${engineVersion(prefix, engine)}`)
      proof.evidence(`bundle: ${execFileSync(process.execPath, [join(BUNDLE!, 'cli.js'), '--version'], { encoding: 'utf8' }).trim()}`)
      const { shared: sharedRuns, own, probe, drafts } = mine()
      // The slow line slows every loopback connection of the container: its row goes last.
      own.sort((a, b) => Number(a.row === 19) - Number(b.row === 19))
      const guest = guestKey(), machine = machineKey()
      proof.keys = { guest: guest.identity, machine: machine.identity }
      if (sharedRuns.length || probe.length || drafts.length) {
        const world = await World.start({ engine, prefix, bundle: BUNDLE!, paired: [machine.entry], guest: guest.guest })
        try {
          const keepFiles = (await world.capabilities()).features?.keepFiles
          proof.evidence(`capabilities: keepFiles ${JSON.stringify(keepFiles ?? null)}`)
          if (!Array.isArray(keepFiles)) throw new Error('the computer offers no keepFiles to the owner\'s phone')
          const shared = new Shared(world)
          for (const { row, run } of sharedRuns) {
            await sharedRow(proof, shared, row, run).catch((error: Error) => {
              proof.record({ row, engine, run, ok: false, reasons: [`stopped: ${scrub(error.message, world)}`] })
              shared.agent = null
            })
          }
          for (const run of probe) {
            await pasteProbe(proof, shared, run).catch((error: Error) => proof.record({ row: 0, probe: 'paste', engine, run, ok: false, reasons: [`stopped: ${scrub(error.message, world)}`] }))
          }
          for (const run of drafts) {
            await draftProbe(proof, shared, run).catch((error: Error) => proof.record({ row: 0, probe: 'draft', engine, run, ok: false, reasons: [`stopped: ${scrub(error.message, world)}`] }))
          }
          if (sharedRuns.length) await countsRow(proof, world, 'shared')
        } finally {
          if (DEBUG) proof.snap(world, 'daemon.log', world.daemon.log())
          await world.close()
        }
      }
      for (const { row, runs } of own) {
        await ownRow(proof, engine, prefix, row, runs).catch((error: Error) => proof.record({ row, engine, run: 0, ok: false, reasons: [`stopped: ${scrub(error.message)}`] }))
      }
      const failed = failures(proof.runs)
      // By row: OK of all, beside them a limit of main's own and the parts not proven; row 9's second half after the
      // Escape, counted; and when row 9's words went, by variant.
      const rows: Record<string, { ok: number; total: number; limit?: string; notProven?: string[] }> = {}
      const went: Record<string, Record<string, number>> = {}
      for (const run of proof.runs.filter((r) => r.row !== 0)) {
        const entry = rows[run.row] ??= { ok: 0, total: 0 }
        entry.total++
        if (run.ok) entry.ok++
        if (run.limit) entry.limit = run.limit
        if (run.notProven && !entry.notProven?.includes(run.notProven)) entry.notProven = [...entry.notProven ?? [], run.notProven]
        if (run.row === 9 && typeof run.went === 'string') { const tally = went[String(run.variant)] ??= {}; tally[run.went] = (tally[run.went] ?? 0) + 1 }
      }
      const escaped = proof.runs.filter((run) => run.row === 9 && run.afterEscape).map((run) => run.afterEscape as AfterEscape)
      const count = (key: keyof AfterEscape) => escaped.filter((e) => e[key] === true).length
      const afterEscape = { runs: escaped.length, wentBefore: count('wentBefore'), boxRead: count('boxRead'), wordsBack: count('wordsBack'),
        markBack: count('markBack'), enterSentWhole: count('enterSentWhole'), wordsElsewhere: count('wordsElsewhere'), markElsewhere: count('markElsewhere'),
        nextTakesThem: count('nextTakesThem'), nextTakesPictures: count('nextTakesPictures') }
      writeFileSync(join(proof.out, 'summary.json'), JSON.stringify({ engine, version: engineVersion(prefix, engine), shard: SHARD,
        runs: proof.runs.length, ok: proof.runs.filter((run) => run.ok).length, rows, row9AfterEscape: afterEscape, row9Went: went }, null, 2))
      expect(failed.map((run) => `row ${run.row} run ${run.run}: ${run.reasons.join(' · ')}`)).toEqual([])
    }, 120 * MIN)
  }
})
