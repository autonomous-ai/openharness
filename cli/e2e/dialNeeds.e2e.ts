/**
 * The Needs you rows of a round dial that says `needs: "v1"`, and Voice with a card
 * (docs/plans/2026-11-30-notice-reply-design.md), on the real daemon: the real `harness device notify` run as an agent's
 * shell runs it, fake engines that run the hooks the daemon installed, a fake backend that hears the dial's words, and a
 * fake dial on the desk (harness/desk.ts) that says what the round firmware says:
 * - a waiting notice is a row that rings once and takes the screen, in place of the question frame and the drawer row of
 *   the other dials; the words spoken into it reach its agent's mod with the notice quoted, its row is gone before the
 *   dial hears they were sent, and the agent's `--list` prints nothing;
 * - a Codex session's card is answered the same through one `codex queue` call;
 * - a permission prompt outside a pane is a row with no button, one id from its ask to its Stop;
 * - a pane's question is a row beside its question frame, named by its request, gone once it is answered;
 * - a screen that waits on the person in a pane, Claude Code's bypass warning, Codex's rate-limit nudge after its turn
 *   or its safety stop after a turn that failed on a safety policy, is a row in Harness's own line for its kind, gone
 *   once the screen goes, none of its words off the pane; one drawn as its turn fails, read before that turn's start
 *   reaches the devices, stays through that start;
 * - beside an old round dial and a Harness Pro, whose frames are today's and name no row, each is told of one ring, and a
 *   dial that says `needs` plugged in later gets the row with none; a card answered on one is gone on all, and a press
 *   on it elsewhere is told so;
 * - unplugged and plugged in again, and asked for by a dial that rebooted with its port open, a row comes back with no
 *   ring and takes no screen;
 * - after the devices restart the rows come back the same way, and Voice on one answers that card alone;
 * - `/clear` between a press of Voice and its send: the words reach neither session;
 * - Clarify, on for Claude Code and Codex where their turn can be told (docs/plans/2026-12-02-notice-long-design.md, D3;
 *   docs/plans/2026-12-08-needs-reply-every-app-design.md): its row offers it, its words reach the agent's mod with the
 *   card's whole text quoted, the card is gone before the dial is told, a request sent again does nothing more, and a
 *   notice of the turn its words start is answered `not needed` with no card; a Codex card offers Voice alone until
 *   Harness's plugin reported a stop of its session;
 * - a question the line cuts (docs/plans/2026-12-02-notice-long-design.md): the row and `--list` hold the line, a
 *   `needs.text` ask is answered the whole text, Voice quotes it whole, and a dial that never asks is sent none of it;
 * - every app's card has Reply (docs/plans/2026-12-08-needs-reply-every-app-design.md, #4829): a Harness pane's card
 *   offers Voice and Clarify, and the words spoken into it reach the pane by the core's delivery with the card quoted, the
 *   row gone before the transcript; pressed while that agent works, the words go in at once as its turn's follow-up and
 *   the card closes the same; held by a draft the person left in the pane's box, the dial is told after a few seconds that
 *   the words are on their way and the card closes, the draft stays as typed, and the words go in once the person clears
 *   it, once;
 * - a card whose session ended leaves the rows with no close and comes back, with no ring, once the same session is
 *   listed again;
 * - Claude Code with Harness's plugin off offers Voice on its card, which answers how to turn the plugin on and keeps it;
 * - ✕ on a row (docs/plans/2026-12-11-pro-needs-ignore-design.md): a card goes from every dial as `ignored` and nothing
 *   reaches its agent, a second press elsewhere changes nothing more, and a permission prompt's row is hidden until a new
 *   prompt, past the Notification hook that follows it.
 * No line of the daemon's log holds a card's line, its id, the words or an outside session's id.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, type Dirent } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { heardClip } from '../src/cable/__fixtures__/heardClip.js'
import { CLAUDE_PLUGIN_OFF, observedAgentId } from '../src/cable/hosts/observed.js'
import { PANE_QUEUED_MS } from '../src/cable/paneDelivery.js'
import { DIAL_PLUGIN_ID } from '../src/devices/dialSkill.js'
import { LocalClient } from './harness/client.js'
import { CodexOutside } from './harness/codexOutside.js'
import { IsolatedDaemon, sourcesCli, until } from './harness/daemon.js'
import { Desk, devicesPids } from './harness/desk.js'
import { FakeBackend, type FakeMachine } from './harness/fakeBackend.js'
import type { DialMessage, FakeDial } from './harness/fakeDial.js'
import { InOrca } from './harness/inOrca.js'
import { inboxPoll } from './harness/modInbox.js'
import { Outside } from './harness/outsideAgent.js'

const LINE = 'Connect the VPN so I can run the staging tests'
/** The line as a waiting card shows it. */
const WAITING = `Waiting · ${LINE}`
/** Words no log line holds by chance. */
const WORDS = 'quokka marmalade zeppelin'
/** A question of 700 letters: the line cuts it at 120 letters, its whole text at 480. */
const LONG = Array.from({ length: 8 }, (_, i) => `Step ${i + 1} of the staging migration rewrites the billing tables and halts there until you approve it.`)
  .join(' ').slice(0, 700)
const SUGGEST = 'Approve it after the backup'
/** What an agent asks again in Clarify's turn, which no dial is to hear. */
const AGAIN = 'Pick the region for the staging database'
/** Clarify's words ("The text" of docs/plans/2026-11-30-notice-reply-design.md), as Diego took them on 2026-12-02 (C1):
 *  written out here, so a change to them is a change to this case too. */
const CLARIFY = 'Your dial notice below did not give me enough to decide. Ask me that question again here, in full: what is '
  + 'going on, why you need me, each option and what it leads to, and what you suggest and why. You may read to get this '
  + 'right. This is not an answer: for this ask, do not choose, start, continue or change anything. Do not ring my dial '
  + 'this turn: I will answer here. That card is closed; leave your other cards open. Then end your turn.'
/** The machine a daemon signs in as, to hear its dial's words: the daemon asks its backend for each transcript. */
const ME: FakeMachine = { machineId: 'c9'.repeat(16), computerId: 'e2e-dial-needs-computer', name: 'Fixture', token: 'e2e-dial-needs-token' }
/** What a round dial says in its greeting, before the needs screen and with it. */
const OLD_ROUND = { appFilter: 'v1', questionTier: 'v1' }
const ROUND = { needs: 'v1', ...OLD_ROUND }
/** The previous Harness Pro firmware's greeting, as deviceNotify.e2e.ts's: the old Pro, with no needs screen. */
const PRO = {
  board: 'pro', swarms: 'members-v1', recap: 'long-v1', activity: 'steps-v1', stats: 'turn-v1', player: 'library-v1',
  ota: 'v1', appFilter: 'v1', questionTier: 'v1', appCards: 'v1',
}
/** For a frame or a row: the devices' restart and a process scan are in it. */
const SEEN_MS = 60_000
/** How long after its last stop, or a change of its state, an agent counts as at rest for a Clarify (observed.ts). */
const SETTLES_MS = 2_000

// The run's bundle when there is one (E2E_BUNDLE), as the daemon runs. Run from the caller's folder, where a bare
// `--import tsx` would not resolve: tsx and the sources by their paths.
const CLI_ENTRY = process.env.E2E_BUNDLE_PATH ? [process.env.E2E_BUNDLE_PATH] : sourcesCli()

type Row = Record<string, unknown>
const rowsOf = (frame: DialMessage): Row[] => (frame.items ?? []) as Row[]
const needsFrames = (dial: FakeDial, since = 0): DialMessage[] => dial.messages.slice(since).filter((m) => m.t === 'needs')
/** The first row of a needs frame since [since] that passes [test]. */
const row = async (dial: FakeDial, test: (row: Row) => boolean, what: string, since = 0): Promise<Row> => {
  const frame = await dial.next((m) => m.t === 'needs' && rowsOf(m).some(test), SEEN_MS, what, since)
  return rowsOf(frame).find(test)!
}
/** The first needs frame since [since] without that row. */
const rowGone = (dial: FakeDial, id: unknown, since: number): Promise<DialMessage> =>
  dial.next((m) => m.t === 'needs' && !rowsOf(m).some((each) => each.id === id), SEEN_MS, 'the row gone', since)
/** The frames since [since] in which that row rang, or may take the screen. */
const said = (dial: FakeDial, id: unknown, what: 'ring' | 'take', since = 0): DialMessage[] =>
  needsFrames(dial, since).filter((frame) => rowsOf(frame).some((each) => each.id === id && each[what] !== undefined))
/** The whole list, asked for as a dial that rebooted with its port open does: it greets as a keepalive and holds none. */
const listAgain = async (dial: FakeDial): Promise<Row[]> => {
  const since = dial.messages.length
  dial.send({ t: 'agents.list' })
  const end = await dial.next((m) => m.t === 'agents.end', SEEN_MS, 'the list', since)
  return rowsOf(await dial.next((m) => m.t === 'needs', SEEN_MS, 'the rows after the list', dial.messages.indexOf(end)))
}
const questions = (dial: FakeDial, agentId: string): DialMessage[] =>
  dial.messages.filter((m) => m.t === 'question' && m.agentId === agentId)
/** The drawers that held a question row of that agent. */
const drawers = (dial: FakeDial, agentId: string): DialMessage[] =>
  dial.messages.filter((m) => m.t === 'notif.replace' && rowsOf(m).some((item) => item.agentId === agentId && item.question))
/** A question frame as every dial without `needs` is asked a notice. */
const asked = (agentId: string, name: string, line = WAITING) => ({
  t: 'question', agentId, name, machine: expect.any(String), id: expect.stringMatching(/^shown:/), questions: [{ key: '', q: line, options: [] }],
})

/** Voice pressed on a card's row, its recording begun and spoken; `done` lets go. */
const beginReply = (dial: FakeDial, agentId: string, replyId: string, uploadId: string): void => {
  dial.send({ t: 'voice.begin', agentId, replyId, uploadId, sr: 16_000, lang: 'en' })
  for (const frame of heardClip()) dial.audio(frame)
}
const endReply = (dial: FakeDial, uploadId: string): Promise<DialMessage> => {
  const since = dial.messages.length
  dial.send({ t: 'voice.end', uploadId })
  return dial.next((m) => (m.t === 'voice.transcript' || m.t === 'voice.error') && m.uploadId === uploadId, SEEN_MS, 'the answer to its words', since)
}
/** Voice on a card, once, as a person answers it. */
const reply = (dial: FakeDial, agentId: string, replyId: string, uploadId: string): Promise<DialMessage> => {
  beginReply(dial, agentId, replyId, uploadId)
  return endReply(dial, uploadId)
}
/** The words as an agent is given them: the person's, then the notice they answer. Its age is told by the minute, so a
 *  slow machine's is read as any. */
const quoted = (id: string, line: string): string => `${WORDS}\n\nMy reply to your dial notice ${id}, asked AGO:\n> ${JSON.stringify(line)}`
/** Clarify's words as an agent is given them, the notice they are of after them, its age read as `quoted`'s. */
const clarified = (id: string, text: string): string => `${CLARIFY}\n\nYour dial notice ${id}, asked AGO:\n> ${JSON.stringify(text)}`
const ageless = (text: string): string => text.replace(/, asked (just now|\d+ min ago):\n/, ', asked AGO:\n')
/** The prompts a Claude Code session took, as its transcript keeps them (fakeEngine.mjs writes Claude Code's records):
 *  the file named by the session, under the engines' projects folder. None before it is written. */
const prompts = (d: IsolatedDaemon, sessionId: string): string[] => {
  const find = (dir: string): string | undefined => {
    let entries: Dirent[]
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return undefined }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      const found = entry.isDirectory() ? find(path) : entry.name === `${sessionId}.jsonl` ? path : undefined
      if (found) return found
    }
    return undefined
  }
  const file = find(d.engineConfig.claudeProjectsDir)
  if (!file) return []
  return readFileSync(file, 'utf8').split('\n').flatMap((line) => {
    try {
      const record = JSON.parse(line) as { type?: string; message?: { content?: unknown } }
      return record.type === 'user' && typeof record.message?.content === 'string' ? [record.message.content] : []
    } catch {
      return []
    }
  })
}

describe('the Needs you rows of a round dial', () => {
  let daemon: IsolatedDaemon | undefined
  let desk: Desk | undefined
  let backend: FakeBackend | undefined
  /** Ends the mods' held polls: one the daemon closed under would fail with nobody to read it. */
  let polls = new AbortController()
  const outside: Outside[] = []
  const children: ChildProcess[] = []
  /** The windows a case opened: closed before their daemon, also after a failure. */
  const windows: LocalClient[] = []
  afterEach(async () => {
    polls.abort()
    polls = new AbortController()
    for (const window of windows.splice(0)) window.close()
    for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    for (const engine of outside.splice(0)) await engine.close()
    await desk?.close()
    await daemon?.close()
    await backend?.close()
    daemon = undefined
    desk = undefined
    backend = undefined
  })

  /** A daemon of its own and a desk. [before] runs once the daemon's folders are made and before it starts. */
  const fresh = async (env: Record<string, string> = {}, before?: (d: IsolatedDaemon) => void): Promise<{ d: IsolatedDaemon; desk: Desk }> => {
    const d = await IsolatedDaemon.create({ env: { CABLE_DISABLE: 'false', ...env } })
    daemon = d
    const file = join(d.root, 'dials.json')
    d.env.HARNESSD_TEST_DIAL_PORT = file
    writeFileSync(file, '[]')
    const theDesk = new Desk(file)
    desk = theDesk
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`) })
    before?.(d)
    await d.start()
    // Claude Code started by hand reads its hooks once, as it starts: they must be in by then.
    await d.hooksInstalled(['claude'])
    return { d, desk: theDesk }
  }
  /** `fresh`, signed in as ME to a fake backend that hears WORDS in whatever the dial records: the session `harness login`
   *  leaves, which the core reads at start. */
  const freshHearing = async (): Promise<{ d: IsolatedDaemon; desk: Desk }> => {
    const relay = await FakeBackend.start()
    backend = relay
    relay.addMachine(ME)
    relay.speech = WORDS
    return fresh({ BACKEND_WS_URL: relay.wsUrl, WEB_URL: relay.httpUrl, ADAPTER_COMPUTER_ID: ME.computerId }, (d) => {
      writeFileSync(join(d.root, 'auth', 'session.json'), JSON.stringify({ version: 1, accessToken: ME.token,
        autonomousEnv: 'prod', computerId: ME.computerId, machineId: ME.machineId,
        expiresAt: Date.now() + 30 * 24 * 3600_000, updatedAt: Date.now(), signInEpoch: 'e2e',
      }), { mode: 0o600 })
    })
  }
  /** A dial on the desk, shown its first list. `needs` is named to the dial that says it and to no other: it leaves its own
   *  screens for the rows only when told. */
  const plugged = async (theDesk: Desk, capabilities: Record<string, string> = ROUND, serial = 'E2E-A', mac = 'e2:e0:00:00:00:0a'): Promise<FakeDial> => {
    const dial = await theDesk.plug(serial, mac, capabilities)
    const welcome = await dial.next((m) => m.t === 'welcome', SEEN_MS, 'a welcome')
    const features = welcome.features as string[]
    if (capabilities.needs) expect(features).toContain('needs')
    else expect(features).not.toContain('needs')
    await dial.next((m) => m.t === 'agents.end', SEEN_MS, 'the first list')
    return dial
  }
  const listed = (dial: FakeDial, agentId: string, since = 0): Promise<DialMessage> =>
    dial.next((m) => m.t === 'agent' && m.id === agentId, SEEN_MS, 'the agent listed', since)
  /** Claude Code in Ghostty, outside Harness. */
  const claudeOutside = async (d: IsolatedDaemon): Promise<Outside> => {
    const engine = await Outside.start(d, 'fix-login', { TERM_PROGRAM: 'ghostty' })
    outside.push(engine)
    return engine
  }
  /** How that Claude Code's shell calls the daemon. */
  const shellOf = (d: IsolatedDaemon, engine: Outside): { caller: Record<string, string>; cwd: string } =>
    ({ caller: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: engine.sessionId }, cwd: join(d.projectsDir, engine.folder) })
  /** Claude Code in Ghostty, outside Harness, listed on the dial, and how its shell calls the daemon. */
  const startOutside = async (d: IsolatedDaemon, dial: FakeDial): Promise<{ engine: Outside; caller: Record<string, string>; cwd: string }> => {
    const engine = await claudeOutside(d)
    await listed(dial, engine.id)
    return { engine, ...shellOf(d, engine) }
  }

  /** The command as an agent's shell runs it: the daemon's environment, the caller's variables, in its folder. */
  const notify = async (d: IsolatedDaemon, caller: Record<string, string>, cwd: string, words: string[]): Promise<{ code: number | null; out: string; err: string }> => {
    const child = spawn(process.execPath, [...CLI_ENTRY, 'device', 'notify', ...words], {
      cwd, env: { ...d.env, TMUX_PANE: '', ...caller }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    children.push(child)
    let out = '', err = ''
    child.stdout!.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
    child.stderr!.on('data', (chunk: Buffer) => { err += chunk.toString('utf8') })
    const code = await new Promise<number | null>((resolve) => child.once('close', resolve))
    return { code, out: out.trim(), err }
  }
  /** A waiting notice shown on the dial: its card's id, which is its row's too. */
  const rung = async (d: IsolatedDaemon, caller: Record<string, string>, cwd: string): Promise<string> => {
    const shown = await notify(d, caller, cwd, [LINE, '--waiting'])
    expect(shown).toMatchObject({ code: 0, out: expect.stringMatching(/^shown [0-9a-f]{8}$/) })
    return shown.out.slice('shown '.length)
  }
  /** The ids of the agent's open cards, as its own `--list` prints them. */
  const open = async (d: IsolatedDaemon, caller: Record<string, string>, cwd: string): Promise<string[]> => {
    const list = await notify(d, caller, cwd, ['--list'])
    expect(list.code, list.err).toBe(0)
    return list.out ? list.out.split('\n').map((line) => line.split(' ')[0]!) : []
  }

  /** Claude Code's mod as it runs: its next poll opened as soon as one ends with nothing, until one is given the dial's
   *  words. They are in `taken` then, and `words` is them. A poll the devices cannot hold fails it. */
  const mod = (d: IsolatedDaemon, sessionId: string): { taken: string[]; words: Promise<string> } => {
    const { signal } = polls
    const taken: string[] = []
    const words = (async () => {
      for (;;) {
        const { status, body } = await inboxPoll(d, sessionId, signal)
        expect(status).toBe(200)
        const { text } = body as { text?: string }
        if (text === undefined) continue
        taken.push(text)
        return text
      }
    })()
    // Ended by afterEach when nobody waits for it: an abort is no failure of the case.
    words.catch(() => {})
    return { taken, words }
  }
  /** The row once Voice reaches its agent, with [act] its buttons: `vc` where Clarify is beside it, on a Claude Code card
   *  its hooks placed (D3), `v` elsewhere. */
  const withVoice = (dial: FakeDial, id: string, act: 'v' | 'vc', since = 0): Promise<Row> =>
    row(dial, (each) => each.id === id && each.act === act, 'Voice on the row', since)

  /** How many cards the daemon's log says went for [reason]. */
  const went = (d: IsolatedDaemon, reason: string): number =>
    d.log().split('\n').filter((line) => line.endsWith(`[device] notice · ${reason}`)).length
  /** The log reaches the test on a path of its own, not behind the dial's frames. */
  const closed = (d: IsolatedDaemon, reason: string, times = 1) =>
    until(`${times} closed by ${reason} in the daemon's log`, () => went(d, reason) === times, 30_000, 50)
  /** No line, no words and nothing of [names], a card's or a row's id or a session's, in the daemon's log. */
  const logHolds = (d: IsolatedDaemon, ...names: unknown[]): void => {
    const kept = [LINE, WORDS, ...names.map(String)]
    expect(d.log().split('\n').filter((line) => kept.some((name) => line.includes(name)))).toEqual([])
  }

  it('a waiting notice rings once on its own row and takes the screen, and the words spoken into it reach its mod with the notice quoted, the row gone before the transcript', async () => {
    const { d, desk } = await freshHearing()
    const dial = await plugged(desk)
    const { engine, caller, cwd } = await startOutside(d, dial)
    const listening = mod(d, engine.sessionId)

    const id = await rung(d, caller, cwd)
    // Clarify is there once its mod's poll is held, which may be after its first frame; Voice is there before, for a live
    // Claude Code no route reaches answers its press with how to reach it (#4829).
    expect(await row(dial, (each) => each.id === id, 'the row')).toEqual({
      id, agentId: engine.id, name: 'fix-login', machine: expect.any(String), engine: 'claude', text: WAITING,
      ageS: expect.any(Number), kind: 'card', act: expect.stringMatching(/^vc?$/), where: 'Ghostty', ring: true, take: true,
    })
    await withVoice(dial, id, 'vc')

    const pressed = dial.messages.length
    const heard = await reply(dial, engine.id, id, 'reply-1')
    expect(heard).toMatchObject({ t: 'voice.transcript', agentId: engine.id, text: WORDS })
    expect(ageless(await listening.words)).toBe(quoted(id, WAITING))
    // The dial goes to the next page as it hears the words were sent: by then its list is without the one they answered.
    const before = needsFrames(dial, pressed).filter((frame) => dial.messages.indexOf(frame) < dial.messages.indexOf(heard))
    expect(before.length).toBeGreaterThan(0)
    expect(before.at(-1)).toMatchObject({ total: 0, items: [] })
    expect(await open(d, caller, cwd)).toEqual([])
    await closed(d, 'voice')

    // In place of what every other dial is told, and one ring for all of it. The list asked for now is the barrier.
    expect(said(dial, id, 'ring')).toHaveLength(1)
    expect(await listAgain(dial)).toEqual([])
    expect(questions(dial, engine.id)).toEqual([])
    expect(drawers(dial, engine.id)).toEqual([])
    logHolds(d, id, engine.sessionId)
  })

  it('Chief reads one Codex decision, keeps a dictated draft private and submits exactly once on Send', async () => {
    const { d, desk } = await freshHearing()
    const mac = 'e2:e0:00:00:00:0a'
    const folder = join(d.env.HOME!, '.config', 'harness')
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    writeFileSync(join(folder, 'pro-relay.key'), JSON.stringify({ mac, key:'Lamp_' + 'q'.repeat(32) }), { mode:0o600 })
    const pro = await plugged(desk, { ...PRO, chief:'v2', needs:'v1' }, 'E2E-A', mac)
    await pro.next(m => m.t === 'chief.ready', SEEN_MS, 'the paired Pro')
    // Keep synthetic speech on the test backend. Text and the Send gesture work silently.
    pro.send({ t:'chief.control', op:'quiet' })
    const codex = new CodexOutside(d, 'api', children, { TERM_PROGRAM:'ghostty' })
    await codex.hook('SessionStart', { source:'startup' })
    await listed(pro, codex.id)
    const caller = { CODEX_THREAD_ID:codex.sessionId }
    const id = await rung(d, caller, codex.cwd)
    await withVoice(pro, id, 'v')
    await pro.next(m => m.t === 'chief.focus' && m.row === id && m.draft === true, SEEN_MS, 'a replyable decision')
    const from = pro.messages.length
    pro.send({ t:'chief.control', op:'news', id })
    const selected = await pro.next(m => m.t === 'chief.answer', SEEN_MS, 'the tapped question', from)
    expect(selected).toMatchObject({ asker:'api', question:WAITING })
    const uploadId = 'ask-chief'
    backend!.speech = 'Reply, ' + WORDS
    pro.send({ t:'voice.begin', agentId:'@chief', uploadId, sr:16000, lang:'en' })
    for (const piece of heardClip()) pro.audio(piece)
    expect(await endReply(pro, uploadId)).toMatchObject({ t:'voice.transcript', text:'' })
    const receipt = await pro.next(m => m.t === 'chief.answer' && m.id !== selected.id, SEEN_MS, 'dictation readback', from)
    expect(receipt).toMatchObject({ target:'api', text:WORDS, voiceReply:true })
    const ledger = join(d.root, 'codex-queue')
    expect(existsSync(ledger)).toBe(false)
    const send = { t:'chief.control', op:'confirm', id:receipt.id }
    const sending = pro.messages.length
    pro.send(send)
    pro.send(send)
    const done = await pro.next(m => m.t === 'chief.answer', SEEN_MS, 'completion', sending)
    expect(done.text).toMatch(/sent|queued/i)
    const calls = readFileSync(ledger,'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(calls.map(({ args }) => args.map(ageless))).toEqual([
      ['queue','--thread',codex.sessionId,'--message=' + quoted(id, WAITING)],
    ])
    expect(await open(d, caller, codex.cwd)).toEqual([])
    expect(d.log()).not.toContain(WORDS)
    expect(await listAgain(pro)).toEqual([])
  })

  it('a Codex session\'s card is answered by one codex queue call with the notice quoted', async () => {
    const { d, desk } = await freshHearing()
    const dial = await plugged(desk)
    const codex = new CodexOutside(d, 'api', children, { TERM_PROGRAM: 'ghostty' })
    await codex.hook('SessionStart', { source: 'startup' })
    await listed(dial, codex.id)
    const caller = { CODEX_THREAD_ID: codex.sessionId }

    const id = await rung(d, caller, codex.cwd)
    expect(await row(dial, (each) => each.id === id, 'the row'))
      .toMatchObject({ agentId: codex.id, name: 'api', engine: 'codex', text: WAITING, kind: 'card', where: 'Ghostty', ring: true, take: true })
    await withVoice(dial, id, 'v')
    expect(await reply(dial, codex.id, id, 'reply-1')).toMatchObject({ t: 'voice.transcript', agentId: codex.id, text: WORDS })

    const ledger = join(d.root, 'codex-queue')
    const calls = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { args: string[]; codexHome: string }) : []
    expect(calls.map(({ args, codexHome }) => ({ args: args.map(ageless), codexHome })))
      .toEqual([{ args: ['queue', '--thread', codex.sessionId, `--message=${quoted(id, WAITING)}`], codexHome: d.env.CODEX_HOME }])
    expect(await open(d, caller, codex.cwd)).toEqual([])
    await closed(d, 'voice')
    expect(said(dial, id, 'ring')).toHaveLength(1)
    expect(await listAgain(dial)).toEqual([])
    expect(questions(dial, codex.id)).toEqual([])
    logHolds(d, id, codex.sessionId)
  })

  it('a permission prompt outside a pane is a row with no button, under one id until its Stop', async () => {
    const { d, desk } = await fresh()
    const dial = await plugged(desk)
    const claude = new InOrca(d, 'in-orca', children)
    await claude.hook('SessionStart', { source: 'startup' })
    await listed(dial, claude.id)
    await claude.hook('UserPromptSubmit', { prompt: 'say hi' })
    await dial.next((m) => m.t === 'turn.started' && m.agentId === claude.id, SEEN_MS, 'its turn started')
    const since = dial.messages.length
    expect(await claude.asked('printf hi')).toMatchObject({ stdout: '', stderr: '', code: 0 })
    const wait = await row(dial, (each) => each.agentId === claude.id, 'the row', since)
    // What is asked, with no app in it: the page says where to answer on a line of its own.
    expect(wait).toEqual({
      id: expect.stringMatching(/^w[0-9a-f]{8}$/), agentId: claude.id, name: 'in-orca', machine: expect.any(String), engine: 'claude',
      text: 'printf hi', ageS: expect.any(Number), kind: 'wait', act: '', where: 'Orca', ring: true, take: true,
    })

    // Its Notification, about 6 s later, is of the same wait: it rings nothing. The list is the barrier.
    await claude.hook('Notification', { message: 'Claude needs your permission', notification_type: 'permission_prompt', permission_mode: 'default' })
    expect(await listAgain(dial)).toMatchObject([{ id: wait.id, kind: 'wait', text: 'printf hi' }])
    expect(said(dial, wait.id, 'ring')).toHaveLength(1)

    // Answered in Orca, the turn goes to its end: the session's Stop.
    const answered = dial.messages.length
    await claude.hook('Stop', { stop_hook_active: false })
    await rowGone(dial, wait.id, answered)
    expect(await listAgain(dial)).toEqual([])
    expect(questions(dial, claude.id)).toEqual([])
    expect(drawers(dial, claude.id)).toEqual([])
    logHolds(d, wait.id, claude.sessionId)
  })

  // The Pro's ✕ (docs/plans/2026-12-11-pro-needs-ignore-design.md): the row goes from every dial, and its agent is told
  // nothing. The Pro that sends it says `needs`, as its firmware with the Needs you screen does.
  /** A Pro whose firmware has the Needs you screen. */
  const PRO_NEEDS = { ...PRO, needs: 'v1' }
  /** The daemon's log says it, by its words alone and the dial's name after them (cableSession.ts logs each word at
   *  most once a second). */
  const logged = (d: IsolatedDaemon, line: string) =>
    until(`"${line}" in the daemon's log`, () => d.log().split('\n').some((each) => each.includes(`${line} [usb `)), 30_000, 50)
  /** The dial is told its rows after its press, taken or refused: the first needs frame since [since]. */
  const answered = (dial: FakeDial, since: number): Promise<DialMessage> =>
    dial.next((m) => m.t === 'needs', SEEN_MS, 'the rows after the press', since)

  it('✕ on a card clears it on every dial, ends it as ignored, and nothing reaches its agent', async () => {
    const { d, desk } = await fresh()
    const pro = await plugged(desk, PRO_NEEDS, 'E2E-P', 'e2:e0:00:00:00:0c')
    const dial = await plugged(desk, ROUND, 'E2E-B', 'e2:e0:00:00:00:0b')
    for (const each of [pro, dial]) expect(each.messages.find((m) => m.t === 'welcome')?.features).toContain('needsIgnore')
    const { engine, caller, cwd } = await startOutside(d, pro)
    await listed(dial, engine.id)
    const listening = mod(d, engine.sessionId)

    const id = await rung(d, caller, cwd)
    for (const each of [pro, dial]) expect(await row(each, (r) => r.id === id, 'the row')).toMatchObject({ kind: 'card', ring: true })
    const onPro = pro.messages.length
    const onDial = dial.messages.length
    pro.send({ t: 'needs.ignore', id })
    await rowGone(pro, id, onPro)
    await rowGone(dial, id, onDial)
    expect(await open(d, caller, cwd)).toEqual([])
    await closed(d, 'ignored')
    await logged(d, 'cable: needs.ignore · card')

    // The lists asked for now are the barrier: nothing went to its mod, no prompt reached it, and the row stayed gone.
    for (const each of [pro, dial]) expect(await listAgain(each)).toEqual([])
    expect(listening.taken).toEqual([])
    expect(engine.ran(d, 'UserPromptSubmit')).toBe(false)

    // Pressed on the other dial too, by a hand already on its way: told its rows, and nothing more is cleared or counted.
    const again = dial.messages.length
    dial.send({ t: 'needs.ignore', id })
    expect(rowsOf(await answered(dial, again))).toEqual([])
    await logged(d, 'cable: needs.ignore · unknown')
    expect(await listAgain(dial)).toEqual([])
    expect(went(d, 'ignored')).toBe(1)
    expect(listening.taken).toEqual([])
    expect(said(pro, id, 'ring')).toHaveLength(1)
    expect(said(dial, id, 'ring')).toHaveLength(1)
    expect(questions(dial, engine.id)).toEqual([])
    // Nothing came forward.
    expect(d.opens()).toEqual([])
    logHolds(d, id, engine.sessionId)
  })

  it('✕ on an outside permission prompt hides its row until a new prompt, and the prompt stays live', async () => {
    const { d, desk } = await fresh()
    const pro = await plugged(desk, PRO_NEEDS, 'E2E-P', 'e2:e0:00:00:00:0c')
    const dial = await plugged(desk, ROUND, 'E2E-B', 'e2:e0:00:00:00:0b')
    const claude = new InOrca(d, 'in-orca', children)
    await claude.hook('SessionStart', { source: 'startup' })
    for (const each of [pro, dial]) await listed(each, claude.id)
    await claude.hook('UserPromptSubmit', { prompt: 'say hi' })
    await dial.next((m) => m.t === 'turn.started' && m.agentId === claude.id, SEEN_MS, 'its turn started')
    const since = dial.messages.length
    expect(await claude.asked('printf hi')).toMatchObject({ stdout: '', stderr: '', code: 0 })
    const wait = await row(dial, (each) => each.agentId === claude.id, 'the row', since)
    expect(wait).toMatchObject({ kind: 'wait', text: 'printf hi', ring: true })
    await row(pro, (each) => each.id === wait.id, 'the row on the Pro')

    const onPro = pro.messages.length
    const onDial = dial.messages.length
    pro.send({ t: 'needs.ignore', id: wait.id })
    await rowGone(pro, wait.id, onPro)
    await rowGone(dial, wait.id, onDial)
    await logged(d, 'cable: needs.ignore · wait')

    // Its Notification, about 6 s later, is of the same prompt: the row stays gone. The lists are the barrier.
    await claude.hook('Notification', { message: 'Claude needs your permission', notification_type: 'permission_prompt', permission_mode: 'default' })
    for (const each of [pro, dial]) expect(await listAgain(each)).toEqual([])

    // A new prompt, with the same words: its row is back under its id, with no ring and no screen.
    const asksAgain = dial.messages.length
    expect(await claude.asked('printf hi')).toMatchObject({ stdout: '', stderr: '', code: 0 })
    expect(await row(dial, (each) => each.id === wait.id, 'the row back', asksAgain)).toMatchObject({ agentId: claude.id, kind: 'wait', text: 'printf hi' })
    expect(await listAgain(pro)).toMatchObject([{ id: wait.id, kind: 'wait' }])
    for (const [each, from] of [[pro, onPro], [dial, onDial]] as const) for (const what of ['ring', 'take'] as const) expect(said(each, wait.id, what, from)).toEqual([])
    expect(said(dial, wait.id, 'ring')).toHaveLength(1)

    // Answered in Orca, the turn goes to its end: the session's Stop.
    const ended = dial.messages.length
    await claude.hook('Stop', { stop_hook_active: false })
    await rowGone(dial, wait.id, ended)
    for (const each of [pro, dial]) expect(await listAgain(each)).toEqual([])
    // Nothing was asked of it or typed into it, and nothing came forward.
    expect(questions(dial, claude.id)).toEqual([])
    expect(d.opens()).toEqual([])
    expect(closes(d)).toEqual([])
    logHolds(d, wait.id, claude.sessionId)
  })

  it('a pane\'s question is a row named by its request beside its question frame, and both go once it is answered', async () => {
    const { d, desk } = await fresh()
    const window = await LocalClient.connect(d)
    const cwd = join(d.projectsDir, 'in-harness')
    mkdirSync(cwd, { recursive: true })
    const created = await window.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = String(created.agent.id)
    await until('the agent to bind its conversation', async () => {
      const { agents } = await window.request<{ agents: Array<Record<string, unknown>> }>('agents_list', { includeStopped: true }, 30_000)
      const found = agents.find((agent) => agent.id === agentId)
      return found?.sessionId && found.status === 'active'
    }, SEEN_MS, 500)
    const dial = await plugged(desk)
    await listed(dial, agentId)

    const isQuestion = (m: DialMessage) => m.t === 'question' && m.agentId === agentId
    const ask = async () => {
      const since = dial.messages.length
      window.send('message', { agentId, content: '!permit printf hi' })
      const question = await dial.next(isQuestion, SEEN_MS, 'the permission asked', since)
      const { q } = (question.questions as Array<{ q: string }>)[0]!
      return { since, question, q, pane: await row(dial, (each) => each.agentId === agentId, 'the row', since) }
    }
    /** Answered on its own screens, which the frame feeds as today. */
    const answer = async ({ question, q, pane }: Awaited<ReturnType<typeof ask>>) => {
      const answered = dial.messages.length
      dial.send({ t: 'answer', agentId, requestId: question.id, answers: { [q]: 'Yes' } })
      await dial.next((m) => m.t === 'question.close' && m.agentId === agentId && m.id === question.id, SEEN_MS, 'the ask closed', answered)
      await rowGone(dial, pane.id, answered)
      await dial.next((m) => m.t === 'summary' && m.agentId === agentId, SEEN_MS, 'its answer', answered)
    }
    // A question first heard within 5 s of the first dial's plug is one that may have stood before it: it neither rings nor
    // opens (needs.ts PANE_SETTLE_MS), and nothing else says when that is over. Asked again until it is.
    const later = await until('a question past the plug\'s settle', async () => {
      const each = await ask()
      if (each.pane.take) return each
      await answer(each)
      return undefined
    }, SEEN_MS)
    const { since, question, q, pane } = later
    expect(pane).toEqual({
      id: `q${createHash('sha256').update(String(question.id)).digest('hex').slice(0, 8)}`, agentId, name: expect.any(String),
      machine: expect.any(String), engine: 'claude', text: q, ageS: expect.any(Number), kind: 'pane', act: '', where: 'Tim', ring: true, take: true,
    })

    await answer(later)
    expect(await listAgain(dial)).toEqual([])
    expect(said(dial, pane.id, 'ring')).toHaveLength(1)
    expect(dial.messages.slice(since).filter(isQuestion)).toHaveLength(1)
    logHolds(d, pane.id)
    window.close()
  })

  // A screen Claude Code waits on the person in, its bypass warning (#5622): the row is Harness's own line for its kind,
  // and none of the screen's words leave the pane.
  it('a pane\'s dialog is a row in Harness\'s own line, gone once its screen goes (#5622)', async () => {
    const { d, desk } = await fresh()
    const window = await LocalClient.connect(d)
    const cwd = join(d.projectsDir, 'in-harness')
    mkdirSync(cwd, { recursive: true })
    const created = await window.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = String(created.agent.id)
    const bound = await until('the agent to bind its conversation', async () => {
      const { agents } = await window.request<{ agents: Array<Record<string, unknown>> }>('agents_list', { includeStopped: true }, 30_000)
      const found = agents.find((agent) => agent.id === agentId)
      return found?.sessionId && found.status === 'active' ? found : null
    }, SEEN_MS, 500)
    const tmuxPane = String(bound.tmuxPane)
    const dial = await plugged(desk)
    await listed(dial, agentId)

    const open = async () => {
      const since = dial.messages.length
      window.send('message', { agentId, content: '!bypass' })
      return { since, pane: await row(dial, (each) => each.agentId === agentId, 'the dialog\'s row', since) }
    }
    /** Esc in the pane closes the warning, and its turn goes to its end. */
    const close = async ({ pane }: Awaited<ReturnType<typeof open>>) => {
      const closed = dial.messages.length
      const ended = window.next((frame) => frame.type === 'turn_ended' && frame.agentId === agentId, SEEN_MS, 'its turn ended')
      await d.tmux.run('send-keys', '-t', tmuxPane, 'Escape')
      await rowGone(dial, pane.id, closed)
      await ended
    }
    // As the question's case: one first heard within 5 s of the plug neither rings nor opens. Opened again until it does.
    const later = await until('a dialog past the plug\'s settle', async () => {
      const each = await open()
      if (each.pane.take) return each
      await close(each)
      return undefined
    }, SEEN_MS)
    const { since, pane } = later
    expect(pane).toMatchObject({
      id: expect.stringMatching(/^d[0-9a-f]{8}$/), agentId, engine: 'claude', text: 'Allow bypass mode?', kind: 'pane', ring: true, take: true,
    })
    expect(await d.capture(tmuxPane)).toContain('Bypass Permissions')

    await close(later)
    expect(await d.capture(tmuxPane)).toContain('(bypass declined)')
    expect(await listAgain(dial)).toEqual([])
    expect(said(dial, pane.id, 'ring', since)).toHaveLength(1)
    // None of the screen's words went to the dial or into the daemon's log.
    expect(JSON.stringify(dial.messages)).not.toContain('Bypass Permissions')
    expect(d.log()).not.toContain('Bypass Permissions')
    logHolds(d, pane.id)
    window.close()
  })

  // Codex 0.178.0 draws its rate-limit nudge once a turn has ended (#5623): read in the window after the turn, the row
  // is Harness's own line for a model switch, and none of the nudge's words leave the pane.
  it('Codex\'s rate-limit nudge after a turn is a row in Harness\'s own line, gone once its screen goes (#5623)',
    async () => {
    const { d, desk } = await fresh()
    const window = await LocalClient.connect(d)
    const cwd = join(d.projectsDir, 'in-harness')
    mkdirSync(cwd, { recursive: true })
    const created = await window.request('agent_create', { engine: 'codex', cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = String(created.agent.id)
    const bound = await until('the agent to bind its conversation', async () => {
      const { agents } = await window.request<{ agents: Array<Record<string, unknown>> }>('agents_list',
        { includeStopped: true }, 30_000)
      const found = agents.find((agent) => agent.id === agentId)
      return found?.sessionId && found.status === 'active' ? found : null
    }, SEEN_MS, 500)
    const tmuxPane = String(bound.tmuxPane)
    const dial = await plugged(desk)
    await listed(dial, agentId)

    const open = async () => {
      const since = dial.messages.length
      window.send('message', { agentId, content: '!ratelimit' })
      return { since, pane: await row(dial, (each) => each.agentId === agentId, 'the nudge\'s row', since) }
    }
    /** Esc in the pane closes the nudge, its turn already over. */
    const close = async ({ pane }: Awaited<ReturnType<typeof open>>) => {
      const closed = dial.messages.length
      await d.tmux.run('send-keys', '-t', tmuxPane, 'Escape')
      await rowGone(dial, pane.id, closed)
    }
    // As the question's case: one first heard within 5 s of the plug neither rings nor opens. Drawn again until it
    // does.
    const later = await until('a nudge past the plug\'s settle', async () => {
      const each = await open()
      if (each.pane.take) return each
      await close(each)
      return undefined
    }, SEEN_MS)
    const { since, pane } = later
    expect(pane).toMatchObject({
      id: expect.stringMatching(/^d[0-9a-f]{8}$/), agentId, engine: 'codex', text: 'Switch model?', kind: 'pane',
      ring: true, take: true,
    })
    expect(await d.capture(tmuxPane)).toContain('Approaching rate limits')

    await close(later)
    expect(await listAgain(dial)).toEqual([])
    expect(said(dial, pane.id, 'ring', since)).toHaveLength(1)
    // None of the screen's words went to the dial or into the daemon's log.
    for (const words of ['Approaching rate limits', 'Keep current model']) {
      expect(JSON.stringify(dial.messages)).not.toContain(words)
      expect(d.log()).not.toContain(words)
    }
    logHolds(d, pane.id)
    window.close()
  })

  // A dialog the daemon reads before it sees its turn's start, as under load (#5682): drawn as the prompt is taken, in
  // the window the turn before left, and that turn, which fails, written only once the row is up. Its start reaches the
  // devices after the row; the dialog still waits, so its row stays through that start, and goes once its screen goes.
  it('a pane dialog read before its failed turn\'s start keeps its row through that start, gone with it (#5682)',
    async () => {
    // The frame log names each card the devices took, on a path of its own: their `processing` card follows each start.
    const { d, desk } = await fresh({ LOG_FRAMES: 'true' })
    const window = await LocalClient.connect(d)
    const cwd = join(d.projectsDir, 'in-harness')
    mkdirSync(cwd, { recursive: true })
    const created = await window.request('agent_create', { engine: 'codex', cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = String(created.agent.id)
    const bound = await until('the agent to bind its conversation', async () => {
      const { agents } = await window.request<{ agents: Array<Record<string, unknown>> }>('agents_list',
        { includeStopped: true }, 30_000)
      const found = agents.find((agent) => agent.id === agentId)
      return found?.sessionId && found.status === 'active' ? found : null
    }, SEEN_MS, 500)
    const tmuxPane = String(bound.tmuxPane)
    const dial = await plugged(desk)
    await listed(dial, agentId)

    const starts = (): number => d.log().split('\n').filter((line) => line.includes('[cable] tee processing')).length
    const open = async () => {
      // A turn that ends first: the daemon reads the pane in the window after it.
      await window.turn(agentId, 'a finished turn', SEEN_MS)
      const since = dial.messages.length
      window.send('message', { agentId, content: '!fail nudge' })
      const pane = await row(dial, (each) => each.agentId === agentId && each.kind === 'pane', 'the dialog\'s row',
        since)
      const before = starts()
      writeFileSync(join(d.engineConfig.root, 'nudge.release'), '')
      await until('the failed turn\'s start told to the devices', () => starts() > before, SEEN_MS, 50)
      return { since, pane }
    }
    /** Esc in the pane closes the dialog, its turn already over. */
    const close = async ({ pane }: Awaited<ReturnType<typeof open>>) => {
      const closed = dial.messages.length
      await d.tmux.run('send-keys', '-t', tmuxPane, 'Escape')
      await rowGone(dial, pane.id, closed)
    }
    // As the question's case: one first heard within 5 s of the plug neither rings nor opens. Drawn again until it
    // does.
    const later = await until('a dialog past the plug\'s settle', async () => {
      const each = await open()
      if (each.pane.take) return each
      await close(each)
      return undefined
    }, SEEN_MS)
    const { since, pane } = later
    expect(pane).toMatchObject({ id: expect.stringMatching(/^d[0-9a-f]{8}$/), agentId, engine: 'codex', ring: true })
    // Its turn's start came and left the row: no frame since dropped it.
    expect((await listAgain(dial)).map((each) => each.id)).toEqual([pane.id])
    expect(needsFrames(dial, since).filter((frame) => !rowsOf(frame).some((each) => each.id === pane.id))).toEqual([])

    await close(later)
    expect(await listAgain(dial)).toEqual([])
    window.close()
  })

  // Codex 0.178.0 draws its safety recourse once a turn has failed on a safety policy (#5653): that turn ends in a
  // task_complete carrying its error and runs no Stop hook, a path the nudge's case does not take. Read in the window
  // after the turn, the row is Harness's own line for a safety stop, and none of the recourse's words leave the pane.
  it('Codex\'s safety stop after a failed turn is a row in Harness\'s own line, gone once its screen goes (#5653)',
    async () => {
    const { d, desk } = await fresh()
    const window = await LocalClient.connect(d)
    const cwd = join(d.projectsDir, 'in-harness')
    mkdirSync(cwd, { recursive: true })
    const created = await window.request('agent_create', { engine: 'codex', cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = String(created.agent.id)
    const bound = await until('the agent to bind its conversation', async () => {
      const { agents } = await window.request<{ agents: Array<Record<string, unknown>> }>('agents_list',
        { includeStopped: true }, 30_000)
      const found = agents.find((agent) => agent.id === agentId)
      return found?.sessionId && found.status === 'active' ? found : null
    }, SEEN_MS, 500)
    const tmuxPane = String(bound.tmuxPane)
    const dial = await plugged(desk)
    await listed(dial, agentId)

    const open = async () => {
      const since = dial.messages.length
      window.send('message', { agentId, content: '!safety' })
      return { since, pane: await row(dial, (each) => each.agentId === agentId, 'the safety stop\'s row', since) }
    }
    /** Esc in the pane closes the recourse, its turn already over. */
    const close = async ({ pane }: Awaited<ReturnType<typeof open>>) => {
      const closed = dial.messages.length
      await d.tmux.run('send-keys', '-t', tmuxPane, 'Escape')
      await rowGone(dial, pane.id, closed)
    }
    // As the question's case: one first heard within 5 s of the plug neither rings nor opens. Drawn again until it
    // does.
    const later = await until('a safety stop past the plug\'s settle', async () => {
      const each = await open()
      if (each.pane.take) return each
      await close(each)
      return undefined
    }, SEEN_MS)
    const { since, pane } = later
    expect(pane).toMatchObject({
      id: expect.stringMatching(/^d[0-9a-f]{8}$/), agentId, engine: 'codex', text: 'Review the safety stop?',
      kind: 'pane', ring: true, take: true,
    })
    expect(await d.capture(tmuxPane)).toContain('You can choose a rewrite')

    await close(later)
    expect(await d.capture(tmuxPane)).not.toContain('You can choose a rewrite')
    expect(await listAgain(dial)).toEqual([])
    expect(said(dial, pane.id, 'ring', since)).toHaveLength(1)
    // The failed turn's words rang nothing of their own: no quota stop, no other row beside the recourse's.
    expect(needsFrames(dial, since).flatMap(rowsOf).filter((each) => each.id !== pane.id)).toEqual([])
    // None of the screen's words went to the dial or into the daemon's log.
    for (const words of ['You can choose a rewrite', 'Give feedback']) {
      expect(JSON.stringify(dial.messages)).not.toContain(words)
      expect(d.log()).not.toContain(words)
    }
    logHolds(d, pane.id)
    window.close()
  })

  // Four firmwares stand on one desk the day this ships: the rows are told to those that say them alone, and every other
  // dial's frames are today's.
  it('an old round dial and a Pro get today\'s frames and no rows, a needs dial plugged in later gets the row with no ring, and a card answered on one is gone on all', async () => {
    const { d, desk } = await freshHearing()
    const old = await plugged(desk, OLD_ROUND)
    const dial = await plugged(desk, ROUND, 'E2E-B', 'e2:e0:00:00:00:0b')
    const pro = await plugged(desk, PRO, 'E2E-P', 'e2:e0:00:00:00:0c')
    const { engine, caller, cwd } = await startOutside(d, dial)
    await listed(old, engine.id)
    await listed(pro, engine.id)
    const listening = mod(d, engine.sessionId)

    const id = await rung(d, caller, cwd)
    expect(await row(dial, (each) => each.id === id, 'the row')).toMatchObject({ ring: true, take: true })
    const isAsked = (m: DialMessage) => m.t === 'question' && m.agentId === engine.id
    const question = await old.next(isAsked, SEEN_MS, 'the notice on the old dial')
    expect(question).toEqual(asked(engine.id, 'fix-login'))
    // The Pro's frames are numbered, and nothing else of them is its own.
    expect(await pro.next(isAsked, SEEN_MS, 'the notice on the Pro'))
      .toEqual({ ...asked(engine.id, 'fix-login'), id: question.id, seq: expect.any(Number) })
    await withVoice(dial, id, 'vc')

    const later = await plugged(desk, ROUND, 'E2E-C', 'e2:e0:00:00:00:0d')
    expect(await row(later, (each) => each.id === id, 'the row on the dial plugged in later'))
      .toMatchObject({ agentId: engine.id, text: WAITING, kind: 'card', act: 'vc' })
    // The old dial's drawer holds the card as its row, as today.
    const since = old.messages.length
    old.send({ t: 'agents.list' })
    const drawer = await old.next((m) => m.t === 'notif.replace', SEEN_MS, 'the drawer sent with the list', since)
    expect(drawer.items).toContainEqual(expect.objectContaining({ agentId: engine.id, name: 'fix-login', summary: WAITING, question: true }))

    const onOld = old.messages.length
    const onPro = pro.messages.length
    const onLater = later.messages.length
    expect(await reply(dial, engine.id, id, 'reply-1')).toMatchObject({ t: 'voice.transcript', agentId: engine.id, text: WORDS })
    expect(ageless(await listening.words)).toBe(quoted(id, WAITING))
    const isClosed = (m: DialMessage) => m.t === 'question.close' && m.agentId === engine.id && m.id === question.id
    await old.next(isClosed, SEEN_MS, 'the card closed on the old dial', onOld)
    await pro.next(isClosed, SEEN_MS, 'the card closed on the Pro', onPro)
    await rowGone(later, id, onLater)
    // Pressed there all the same, as by a hand already on its way: nothing is sent.
    expect(await reply(later, engine.id, id, 'reply-2')).toMatchObject({ t: 'voice.error', message: 'Answered elsewhere.' })
    expect(listening.taken).toHaveLength(1)
    expect(await open(d, caller, cwd)).toEqual([])
    await closed(d, 'voice')

    // One ring a dial for all of it: today's dials by their question, the needs dial by its row, the later one none.
    expect(questions(old, engine.id)).toHaveLength(1)
    expect(questions(pro, engine.id)).toHaveLength(1)
    for (const today of [old, pro]) expect(needsFrames(today)).toEqual([])
    expect(said(dial, id, 'ring')).toHaveLength(1)
    for (const what of ['ring', 'take'] as const) expect(said(later, id, what)).toEqual([])
    for (const rows of [dial, later]) {
      expect(questions(rows, engine.id)).toEqual([])
      expect(drawers(rows, engine.id)).toEqual([])
    }
    logHolds(d, id, engine.sessionId)
  })

  it('unplugged and plugged in again, or rebooted with its port open, a dial gets the row with no ring and no screen, until --done', async () => {
    const { d, desk } = await fresh()
    const dial = await plugged(desk)
    const { engine, caller, cwd } = await startOutside(d, dial)
    const id = await rung(d, caller, cwd)
    expect(await row(dial, (each) => each.id === id, 'the row')).toMatchObject({ ring: true, take: true })

    await desk.unplug('E2E-A')
    const again = await plugged(desk)
    expect(await row(again, (each) => each.id === id, 'the row back')).toMatchObject({ agentId: engine.id, name: 'fix-login', text: WAITING, kind: 'card' })
    expect(await listAgain(again)).toMatchObject([{ id, text: WAITING }])
    for (const what of ['ring', 'take'] as const) expect(said(again, id, what)).toEqual([])

    const since = again.messages.length
    expect(await notify(d, caller, cwd, ['--done', id])).toMatchObject({ code: 0, out: '' })
    await rowGone(again, id, since)
    await closed(d, 'done')
    expect(await listAgain(again)).toEqual([])
    for (const on of [dial, again]) {
      expect(questions(on, engine.id)).toEqual([])
      expect(drawers(on, engine.id)).toEqual([])
    }
    logHolds(d, id, engine.sessionId)
  })

  it('after the devices restart an agent\'s two cards come back as two rows with no ring and no screen, and Voice on one answers it alone', async () => {
    const { d, desk } = await freshHearing()
    const dial = await plugged(desk)
    const { engine, caller, cwd } = await startOutside(d, dial)
    // A turn, so the scan after the restart finds its conversation.
    engine.type('before the restart')
    await until('its Stop hook to run', () => engine.ran(d, 'Stop'), 30_000, 100)
    await engine.idle(d)
    const id = await rung(d, caller, cwd)
    expect(await row(dial, (each) => each.id === id, 'the row')).toMatchObject({ ring: true, take: true })

    // An agent rings once a minute, so its plain card goes in as the devices would have kept it, behind the waiting one.
    // The devices go at once, before anything of theirs can write the file again.
    const file = join(d.dataDir, 'dial-notices.json')
    const stored = () => {
      try { return JSON.parse(readFileSync(file, 'utf8')) as { v: number; cards: Array<Record<string, unknown>> } } catch { return undefined }
    }
    const kept = await until('the card in the file', () => {
      const now = stored()
      return now?.cards.some((card) => String(card.id).startsWith(`shown:${id}`)) && now
    }, 30_000, 50)
    const plain = 'Rotate the staging keys too'
    const plainId = randomUUID()
    const plainRow = plainId.slice(0, 8)
    kept.cards.push({ ...kept.cards[0], id: `shown:${plainId}`, line: plain, at: (kept.cards[0]!.at as number) + 1 })
    writeFileSync(file, JSON.stringify(kept))
    const back = dial.messages.length
    for (const pid of devicesPids(d)) process.kill(pid, 'SIGKILL')
    await until('both cards restored', () => d.log().includes('[device] notices · restored 2 · aged out 0'), SEEN_MS, 50)
    await dial.welcomeAfter(back, SEEN_MS)
    // Newest first, each a page of its own: no row says it is one of two.
    const frame = await dial.next((m) => m.t === 'needs' && rowsOf(m).length === 2, SEEN_MS, 'both rows back', back)
    expect(frame).toMatchObject({ total: 2, items: [
      { id: plainRow, agentId: engine.id, name: 'fix-login', text: plain, kind: 'card' },
      { id, agentId: engine.id, name: 'fix-login', text: WAITING, kind: 'card' },
    ] })

    await listed(dial, engine.id, back)
    const listening = mod(d, engine.sessionId)
    // The scan found it after the restart, and no hook of it came since to place it: no Clarify until one does.
    await withVoice(dial, plainRow, 'v', back)
    const pressed = dial.messages.length
    expect(await reply(dial, engine.id, plainRow, 'reply-1')).toMatchObject({ t: 'voice.transcript', agentId: engine.id, text: WORDS })
    expect(ageless(await listening.words)).toBe(quoted(plainRow, plain))
    expect(rowsOf(await rowGone(dial, plainRow, pressed))).toMatchObject([{ id }])
    expect(await open(d, caller, cwd)).toEqual([id])
    await closed(d, 'voice')

    // The agent closes the other itself, from the file too.
    const since = dial.messages.length
    expect(await notify(d, caller, cwd, ['--done', id])).toMatchObject({ code: 0, out: '' })
    await rowGone(dial, id, since)
    await until('the file emptied', () => stored()?.cards.length === 0, 30_000, 50)
    for (const what of ['ring', 'take'] as const) for (const each of [id, plainRow]) expect(said(dial, each, what, back)).toEqual([])
    expect(questions(dial, engine.id)).toEqual([])
    logHolds(d, id, plainRow, plain, engine.sessionId)
  })

  // The words are for the session that rang, pinned as Voice is pressed: the same terminal's next conversation never asked.
  it('/clear between a press of Voice and its send: the words reach neither session, and the dial says so', async () => {
    const { d, desk } = await freshHearing()
    const dial = await plugged(desk)
    const { engine, caller, cwd } = await startOutside(d, dial)
    const asking = mod(d, engine.sessionId)
    const id = await rung(d, caller, cwd)
    await withVoice(dial, id, 'vc')

    beginReply(dial, engine.id, id, 'reply-1')
    // The read answered now is the barrier: the devices have handled the press, and pinned its card, by then.
    const begun = dial.messages.length
    dial.send({ t: 'question.read', agentId: engine.id, requestId: 'read-1' })
    await dial.next((m) => m.t === 'question.state' && m.requestId === 'read-1', SEEN_MS, 'the press handled', begun)

    engine.type('!clear')
    const cleared = new RegExp(`claude pid=${engine.pid} SessionStart\\(clear\\) session=(\\S+) ran`)
    const next = await until('its next conversation', () => d.hookLog().match(cleared)?.[1], 30_000, 100)
    expect(next).not.toBe(engine.sessionId)
    // Listed, so the end of the one before it, which its hook told first, is known. It listens too: nothing but the check
    // keeps the words from it.
    await listed(dial, observedAgentId('claude', next), begun)
    const listening = mod(d, next)

    expect(await endReply(dial, 'reply-1')).toMatchObject({ t: 'voice.error', message: 'Not sent. Its session changed.' })
    expect(asking.taken).toEqual([])
    expect(listening.taken).toEqual([])
    // Its session is over, so its card goes with it, as today, and no voice is counted for it.
    await rowGone(dial, id, begun)
    expect(await open(d, caller, cwd)).toEqual([])
    await closed(d, 'gone')
    expect(went(d, 'voice')).toBe(0)
    logHolds(d, id, engine.sessionId, next)
  })

  // Clarify is on for Claude Code alone (Diego, 2026-12-02, D3): its agent is asked to ask that question again, in full, in
  // its own app, and the turn those words start rings nothing.
  it('Clarify on a Claude Code card: its words reach the mod with the whole text quoted, the card closes before the dial is told, a request sent again goes once, and a notice of its turn is not needed', async () => {
    const { d, desk } = await fresh()
    // Clarify's turn is told by its agent's process record, which the devices find in their look at the machine, kept
    // 5 s (OpenSessions, lib/sessionSearch/external.ts). A card is pressed long after its session started, so that look
    // holds the session; one started after the dial's plug and pressed within the 5 s, as a test does, is in no look yet,
    // and its turn is not known to be Clarify's (observed.ts recordBusy). So Claude Code is open before the dial is
    // plugged in, and the devices, which start with the dial, look at the machine after it. Its start reached no devices:
    // the turn it works since places it.
    const engine = await claudeOutside(d)
    const dial = await plugged(desk)
    engine.type('before the card')
    await listed(dial, engine.id)
    // Its end told before the card's press, so the summary of Clarify's turn is the one after it.
    await dial.next((m) => m.t === 'summary' && m.agentId === engine.id && m.restore === undefined, SEEN_MS, 'its turn told done')
    // Clarify goes in any state, and its turn is held quiet only where it reached an agent at rest, 2 s from its last change
    // (observed.ts TURN_SETTLE_MS), told before that summary (Diego, 2026-12-03). Pressed sooner, its turn rings as any.
    const restsAt = Date.now() + SETTLES_MS
    const { caller, cwd } = shellOf(d, engine)
    const listening = mod(d, engine.sessionId)
    const shown = await notify(d, caller, cwd, [LONG, '--suggest', SUGGEST, '--waiting'])
    expect(shown).toMatchObject({ code: 0, out: expect.stringMatching(/^shown [0-9a-f]{8}$/) })
    const id = shown.out.slice('shown '.length)
    // Clarify is there once its mod's poll is held, as Voice is.
    const line = String((await row(dial, (each) => each.id === id && each.act === 'vc', 'Clarify on the row')).text)
    const since = dial.messages.length
    dial.send({ t: 'needs.text', id })
    const full = String((await dial.next((m) => m.t === 'needs.text' && m.id === id, SEEN_MS, 'the whole text', since)).text)
    expect(full).not.toBe(line)

    await until('its agent at rest', () => Date.now() >= restsAt, SETTLES_MS + 1_000, 50)
    const pressed = dial.messages.length
    dial.send({ t: 'clarify', id, requestId: 'clarify-1' })
    const answer = await dial.next((m) => m.t === 'clarify.result', SEEN_MS, 'the answer to Clarify', pressed)
    expect(answer).toEqual({ t: 'clarify.result', id, requestId: 'clarify-1', ok: true })
    expect(ageless(await listening.words)).toBe(clarified(id, full))
    // The dial goes on as it hears the words were sent: by then its list is without the card they were of.
    const before = needsFrames(dial, pressed).filter((frame) => dial.messages.indexOf(frame) < dial.messages.indexOf(answer))
    expect(before.length).toBeGreaterThan(0)
    expect(before.at(-1)).toMatchObject({ total: 0, items: [] })

    // Claude Code's mod submits the words as its next prompt; the fake's turn is typed in their place, at once, as the mod
    // does, and held open while the agent asks again.
    engine.type('!until clarify-turn')
    await dial.next((m) => m.t === 'turn.started' && m.agentId === engine.id, SEEN_MS, 'its turn started', pressed)
    expect(await notify(d, caller, cwd, [AGAIN, '--waiting'])).toEqual({ code: 0, out: 'not needed', err: '' })
    expect(await open(d, caller, cwd)).toEqual([])
    await closed(d, 'clarify')
    writeFileSync(join(d.engineConfig.root, 'clarify-turn.release'), '')
    // Its card is gone, and the turn asked nobody: its end is drawn and rings nothing.
    expect(await dial.next((m) => m.t === 'summary' && m.agentId === engine.id, SEEN_MS, 'its answer', pressed))
      .toMatchObject({ tier: 'silent', silent: true })

    // Sent again, as by a dial whose answer was lost: the first answer, and nothing goes again. A second send would be
    // taken by this poll before its answer came.
    const again = mod(d, engine.sessionId)
    const resent = dial.messages.length
    dial.send({ t: 'clarify', id, requestId: 'clarify-1' })
    expect(await dial.next((m) => m.t === 'clarify.result', SEEN_MS, 'the answer sent again', resent)).toEqual(answer)
    expect(again.taken).toEqual([])
    expect(went(d, 'clarify')).toBe(1)

    // The list asked for now is the barrier: no row came back of the card or came of the notice not needed, so nothing rang
    // or took the screen.
    expect(await listAgain(dial)).toEqual([])
    expect(needsFrames(dial, dial.messages.indexOf(answer)).flatMap(rowsOf)).toEqual([])
    for (const what of ['ring', 'take'] as const) expect(said(dial, id, what, pressed)).toEqual([])
    expect(questions(dial, engine.id)).toEqual([])
    expect(drawers(dial, engine.id)).toEqual([])
    logHolds(d, id, line, full, LONG.slice(0, 40), AGAIN, engine.sessionId)
  })

  // Clarify is Codex's too (Diego, 2026-12-08), but only where its turn can be told (C6): until Harness's plugin reported a
  // stop of its session, nothing says that a prompt the person answered is over, and what it does next is work.
  it('a Codex session\'s card offers Voice and no Clarify before Harness\'s plugin was heard', async () => {
    const { d, desk } = await fresh()
    const dial = await plugged(desk)
    const codex = new CodexOutside(d, 'api', children, { TERM_PROGRAM: 'ghostty' })
    await codex.hook('SessionStart', { source: 'startup' })
    await listed(dial, codex.id)
    const id = await rung(d, { CODEX_THREAD_ID: codex.sessionId }, codex.cwd)
    await withVoice(dial, id, 'v')
    // The list asked for now is the barrier: every frame of the row is in by then.
    expect(await listAgain(dial)).toMatchObject([{ id, engine: 'codex', act: 'v' }])
    expect(needsFrames(dial).flatMap(rowsOf).filter((each) => each.id === id && each.act === 'vc')).toEqual([])
    logHolds(d, id, codex.sessionId)
  })

  // A question the line cuts (docs/plans/2026-12-02-notice-long-design.md): its row, its --list and a dial that does not
  // ask keep the line; the whole text goes only to the dial that asks for it, and Voice quotes it whole.
  it('a notice of 480 letters: its row is the line, needs.text answers the whole text, Voice quotes it whole, --list prints the line, and a dial that never asks gets the line alone', async () => {
    const { d, desk } = await freshHearing()
    const dial = await plugged(desk)
    const quiet = await plugged(desk, ROUND, 'E2E-B', 'e2:e0:00:00:00:0b')
    for (const each of [dial, quiet]) expect(each.messages.find((m) => m.t === 'welcome')?.features).toContain('needsText')
    const { engine, caller, cwd } = await startOutside(d, dial)
    const listening = mod(d, engine.sessionId)

    const shown = await notify(d, caller, cwd, [LONG, '--suggest', SUGGEST, '--waiting'])
    expect(shown).toMatchObject({ code: 0, out: expect.stringMatching(/^shown [0-9a-f]{8}$/) })
    const id = shown.out.slice('shown '.length)
    /** The question as a text holds it, between its opening and its suggestion. */
    const cut = (text: string): string => text.slice('Waiting · '.length, -`… · Suggest: ${SUGGEST}`.length)
    const line = String((await row(dial, (each) => each.id === id, 'the row')).text)
    expect(line).toMatch(new RegExp(`^Waiting · Step 1 .*… · Suggest: ${SUGGEST}$`))
    expect([...line].length).toBeLessThanOrEqual(120)
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(239)
    expect(LONG.startsWith(cut(line))).toBe(true)

    const since = dial.messages.length
    dial.send({ t: 'needs.text', id })
    const answer = await dial.next((m) => m.t === 'needs.text' && m.id === id, SEEN_MS, 'the whole text', since)
    const full = String(answer.text)
    expect(answer).toEqual({ t: 'needs.text', id, text: full })
    expect([...full].length).toBe(480)
    expect(full.endsWith(`… · Suggest: ${SUGGEST}`)).toBe(true)
    expect(cut(full).startsWith(cut(line))).toBe(true)
    expect(LONG.startsWith(cut(full))).toBe(true)

    expect(await row(quiet, (each) => each.id === id, 'the row on the dial that never asks')).toMatchObject({ text: line })
    const list = await notify(d, caller, cwd, ['--list'])
    expect(list.code, list.err).toBe(0)
    const [card, age, kind, ...words] = list.out.split(' ')
    expect({ card, age, kind, line: words.join(' ') }).toEqual({ card: id, age: expect.stringMatching(/^\d+[smh]$/), kind: 'waiting', line })

    await withVoice(dial, id, 'vc')
    expect(await reply(dial, engine.id, id, 'reply-1')).toMatchObject({ t: 'voice.transcript', agentId: engine.id, text: WORDS })
    expect(ageless(await listening.words)).toBe(quoted(id, full))
    expect(await open(d, caller, cwd)).toEqual([])
    await closed(d, 'voice')

    // The list asked for now is the barrier: everything the quiet dial was sent is in by then.
    expect(await listAgain(quiet)).toEqual([])
    expect(dial.messages.filter((m) => m.t === 'needs.text')).toHaveLength(1)
    expect(quiet.messages.filter((m) => m.t === 'needs.text')).toEqual([])
    logHolds(d, id, line, full, LONG.slice(0, 40), engine.sessionId)
  })

  // Every app's card has Reply (docs/plans/2026-12-08-needs-reply-every-app-design.md, #4829).

  /** A Claude Code agent in a Harness pane, made as the desktop makes one, bound to its conversation and listed on the
   *  dial, and how its shell calls the daemon. Its daemon is freshHearing's, signed in as ME: it serves under the account's
   *  machine id, and a window that selects the computer's own is relayed to the backend and never connects. */
  const inHarness = async (d: IsolatedDaemon, dial: FakeDial, folder: string):
    Promise<{ agentId: string; sessionId: string; tmuxPane: string; window: LocalClient; caller: Record<string, string>; cwd: string }> => {
    const window = await LocalClient.connect(d, { machineId: ME.machineId })
    windows.push(window)
    const cwd = join(d.projectsDir, folder)
    mkdirSync(cwd, { recursive: true })
    const created = await window.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = String(created.agent.id)
    const bound = await until('the agent to bind its conversation', async () => {
      const { agents } = await window.request<{ agents: Array<Record<string, unknown>> }>('agents_list', { includeStopped: true }, 30_000)
      const found = agents.find((agent) => agent.id === agentId)
      return found?.sessionId && found.status === 'active' ? found : null
    }, SEEN_MS, 500)
    await listed(dial, agentId)
    const sessionId = String(bound.sessionId)
    return { agentId, sessionId, tmuxPane: String(bound.tmuxPane), window, caller: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: sessionId }, cwd }
  }
  /** Lines of the daemon's log that say a card went, for any reason (notices.ts). */
  const closes = (d: IsolatedDaemon): string[] => d.log().split('\n').filter((line) => /\[device\] notice · \S+$/.test(line))

  // Before #4829 a Harness pane's card had no button (P6) and only its agent's --done closed a waiting one (`once`): the
  // devices had no door to the pane. Its words now go by the core's delivery, which says whether they reached it.
  it('a Harness pane\'s card offers Voice and Clarify, and the words spoken into it reach the pane with the card quoted, the row gone before the transcript', async () => {
    const { d, desk } = await freshHearing()
    const dial = await plugged(desk)
    const { agentId, sessionId, caller, cwd } = await inHarness(d, dial, 'in-harness')

    const id = await rung(d, caller, cwd)
    // Whole: Voice and Clarify at once, as the core says the pane's engine runs, and no `once`.
    expect(await row(dial, (each) => each.id === id, 'the row')).toEqual({
      id, agentId, name: expect.any(String), machine: expect.any(String), engine: 'claude', text: WAITING,
      ageS: expect.any(Number), kind: 'card', act: 'vc', where: 'Tim', ring: true, take: true,
    })

    const pressed = dial.messages.length
    const heard = await reply(dial, agentId, id, 'reply-1')
    expect(heard).toMatchObject({ t: 'voice.transcript', agentId, text: WORDS })
    // The pane's next prompt: the words, then the card they answer.
    const taken = await until('the words in the pane', () => prompts(d, sessionId).find((prompt) => prompt.includes(WORDS)), 30_000, 100)
    expect(taken.startsWith(WORDS)).toBe(true)
    expect(taken).toContain(`My reply to your dial notice ${id}, asked `)
    expect(taken).toContain(`> ${JSON.stringify(WAITING)}`)
    // Reached, so the card went before the dial heard the words were sent.
    const before = needsFrames(dial, pressed).filter((frame) => dial.messages.indexOf(frame) < dial.messages.indexOf(heard))
    expect(before.length).toBeGreaterThan(0)
    expect(before.at(-1)).toMatchObject({ total: 0, items: [] })
    expect(await open(d, caller, cwd)).toEqual([])
    await closed(d, 'voice')
    await until('"[device] pane words · reached" in the daemon\'s log', () => d.log().includes('[device] pane words · reached'), 30_000, 50)

    expect(said(dial, id, 'ring')).toHaveLength(1)
    expect(await listAgain(dial)).toEqual([])
    expect(questions(dial, agentId)).toEqual([])
    expect(drawers(dial, agentId)).toEqual([])
    logHolds(d, id)
  })

  // A working Claude Code takes a delivery typed into its turn as that turn's follow-up (#4836, #4850, typed_mid_turn):
  // the words reach it at once, logged reached and never queued (PANE_QUEUED_MS), and the card goes as at its prompt. The
  // log line says it, not a clock: a bound of PANE_QUEUED_MS from the press would count the upload and its transcription.
  it('a Harness pane at work: Voice on its card goes into the running turn at once, the words land in the pane once, and the card closes', async () => {
    const { d, desk } = await freshHearing()
    const dial = await plugged(desk)
    const { agentId, sessionId, window, caller, cwd } = await inHarness(d, dial, 'in-harness')
    // A turn held open until its next prompt.
    const started = dial.messages.length
    window.send('message', { agentId, content: '!hold' })
    await dial.next((m) => m.t === 'turn.started' && m.agentId === agentId, SEEN_MS, 'its turn started', started)

    const id = await rung(d, caller, cwd)
    await row(dial, (each) => each.id === id && each.act === 'vc', 'Voice on the row')
    const pressed = dial.messages.length
    const heard = await reply(dial, agentId, id, 'reply-1')
    expect(heard).toMatchObject({ t: 'voice.transcript', agentId, text: WORDS })
    const taken = await until('the words in the pane', () => prompts(d, sessionId).find((prompt) => prompt.includes(WORDS)), 30_000, 100)
    expect(taken.startsWith(WORDS)).toBe(true)
    expect(taken).toContain(`My reply to your dial notice ${id}, asked `)
    // Reached, so the card went before the dial heard the words were sent.
    const before = needsFrames(dial, pressed).filter((frame) => dial.messages.indexOf(frame) < dial.messages.indexOf(heard))
    expect(before.at(-1)).toMatchObject({ total: 0, items: [] })
    expect(await open(d, caller, cwd)).toEqual([])
    await closed(d, 'voice')
    await until('"[device] pane words · reached" in the daemon\'s log', () => d.log().includes('[device] pane words · reached'), 30_000, 50)

    // Typed once: no Enter or paste again, and the dial was told nothing else. A press is answered once, so reached
    // logged means it was not answered queued first.
    expect(prompts(d, sessionId).filter((prompt) => prompt.includes(WORDS))).toHaveLength(1)
    expect(d.log()).not.toContain('[device] pane words · queued')
    expect(await listAgain(dial)).toEqual([])
    expect(said(dial, id, 'ring')).toHaveLength(1)
    logHolds(d, id)
  })

  // A person's draft in the pane's box holds a delivery, which would be typed into it and sent with it (#4843): the core
  // keeps the words and types them once the box is empty (lib/sessionInput.ts, BOX_NOT_EMPTY). Heard queued and nothing
  // more for PANE_QUEUED_MS, the press is answered as sent and its card goes, as a press again would send the words
  // twice. #4859 took a delivery still held at 20 s back and said its agent was busy, a second busy check on top of the
  // core's own delivery that #5173 removed.
  it('a Harness pane whose box holds the person\'s draft: Voice on its card is answered queued and the card closes, the draft stays as typed, and the words go in once the person clears it, once', async () => {
    const { d, desk } = await freshHearing()
    const dial = await plugged(desk)
    const { agentId, sessionId, tmuxPane, caller, cwd } = await inHarness(d, dial, 'in-harness')
    const draft = 'a draft the person is still writing'
    await d.tmux.run('send-keys', '-t', tmuxPane, '-l', draft)
    await until('the draft to be drawn', async () => (await d.capture(tmuxPane)).includes(draft) || null, 15_000, 250)

    const id = await rung(d, caller, cwd)
    await row(dial, (each) => each.id === id && each.act === 'vc', 'Voice on the row')
    const pressed = dial.messages.length
    const pressedAt = Date.now()
    const heard = await reply(dial, agentId, id, 'reply-1')
    expect(heard).toMatchObject({ t: 'voice.transcript', agentId, text: WORDS })
    // Its wait runs from the send, after the words were heard: later than the press.
    expect(Date.now() - pressedAt).toBeGreaterThanOrEqual(PANE_QUEUED_MS)
    // Queued, so the card went before the dial heard the words were sent.
    const before = needsFrames(dial, pressed).filter((frame) => dial.messages.indexOf(frame) < dial.messages.indexOf(heard))
    expect(before.at(-1)).toMatchObject({ total: 0, items: [] })
    expect(await open(d, caller, cwd)).toEqual([])
    await closed(d, 'voice')
    await until('"[device] pane words · queued" in the daemon\'s log', () => d.log().includes('[device] pane words · queued'), 30_000, 50)

    // Nothing reached the pane while the draft is there, and the draft is as the person typed it.
    expect(prompts(d, sessionId).filter((prompt) => prompt.includes(WORDS))).toEqual([])
    const pane = await d.capture(tmuxPane)
    expect(pane.split('\n').filter((line) => line.includes(draft))).toHaveLength(1)
    expect(pane).not.toContain(WORDS)

    // The person deletes the draft: the core, reading the box each second, types the words it held, once.
    await d.tmux.run('send-keys', '-t', tmuxPane, ...Array<string>(draft.length).fill('BSpace'))
    const taken = await until('the words in the pane', () => prompts(d, sessionId).find((prompt) => prompt.includes(WORDS)), 30_000, 100)
    expect(taken.startsWith(WORDS)).toBe(true)
    expect(taken).toContain(`My reply to your dial notice ${id}, asked `)
    expect(prompts(d, sessionId).filter((prompt) => prompt.includes(WORDS))).toHaveLength(1)
    // The press was answered once, at queued: what the core did with the words after that tells the dial nothing.
    expect(d.log()).not.toContain('[device] pane words · busy')
    expect(d.log()).not.toContain('[device] pane words · reached')
    expect(await listAgain(dial)).toEqual([])
    expect(said(dial, id, 'ring')).toHaveLength(1)
    logHolds(d, id)
  })

  // A gone session takes no words: its card is no longer offered as answerable, but nobody answered it, so it is not
  // closed, and the same session back finds it as it was.
  it('an outside Claude Code\'s card leaves the rows when its session ends, with no close, and is back with no ring when it is listed again', async () => {
    const { d, desk } = await fresh()
    const dial = await plugged(desk)
    const { engine, caller, cwd } = await startOutside(d, dial)
    const id = await rung(d, caller, cwd)
    expect(await row(dial, (each) => each.id === id, 'the row')).toMatchObject({ agentId: engine.id, ring: true, take: true })

    // Its SessionEnd, as the person leaves Claude Code.
    const left = dial.messages.length
    engine.type('!exit')
    await until('its SessionEnd hook to run', () => engine.ran(d, 'SessionEnd'), 30_000, 100)
    const gone = dial.messages.indexOf(await rowGone(dial, id, left))
    // Still its agent's: its --list holds it, and nothing said it went.
    expect(await open(d, caller, cwd)).toEqual([id])
    expect(closes(d)).toEqual([])

    // The same session resumed in a new process, as `claude --resume` does: listed again, its card is a row again. The rows
    // are told as the session comes back, but the ring is read once a second: a resume within that second sends no agent
    // frame, as the ring never showed it ended (Linux CI resumed 0.6 s after the end, 2026-12-08).
    const back = await Outside.start(d, 'fix-login', { TERM_PROGRAM: 'ghostty' }, undefined, { resume: engine.sessionId })
    outside.push(back)
    expect(back.sessionId).toBe(engine.sessionId)
    expect(await row(dial, (each) => each.id === id, 'the row back', gone))
      .toMatchObject({ agentId: engine.id, name: 'fix-login', text: WAITING, kind: 'card' })
    // The list asked for now is the barrier: every frame of its return is in by then, and it lists the agent live, its Voice
    // back (an ended one is `s` alone). It rang once, before it left.
    const asked = dial.messages.length
    expect(await listAgain(dial)).toMatchObject([{ id, agentId: engine.id, text: WAITING }])
    expect(dial.messages.slice(asked).filter((m) => m.t === 'agent' && m.id === back.id).at(-1))
      .toMatchObject({ caps: expect.stringContaining('v') })
    for (const what of ['ring', 'take'] as const) expect(said(dial, id, what, left)).toEqual([])
    expect(said(dial, id, 'ring')).toHaveLength(1)
    expect(await open(d, caller, cwd)).toEqual([id])
    expect(closes(d)).toEqual([])
    logHolds(d, id, engine.sessionId)
  })

  // Its own face already refuses voice with how to reach it: its card's Voice says the same, where the row said only
  // "Answer in Ghostty" before #4829.
  it('Claude Code with Harness\'s plugin off: its card offers Voice, which answers For voice, run: harness device claude enable, and the card stays', async () => {
    const { d, desk } = await freshHearing()
    // Turned off in the user settings of the home its transcript is in, as `claude plugin disable` leaves them: no mod
    // polls, and no hook tells Clarify's turn.
    const settings = join(dirname(d.env.CLAUDE_PROJECTS_DIR!), 'settings.json')
    const current = (existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')) : {}) as { enabledPlugins?: Record<string, boolean> }
    writeFileSync(settings, JSON.stringify({ ...current, enabledPlugins: { ...current.enabledPlugins, [DIAL_PLUGIN_ID]: false } }))
    const dial = await plugged(desk)
    const { engine, caller, cwd } = await startOutside(d, dial)

    const id = await rung(d, caller, cwd)
    expect(await row(dial, (each) => each.id === id, 'the row'))
      .toMatchObject({ agentId: engine.id, engine: 'claude', text: WAITING, kind: 'card', act: 'v', where: 'Ghostty', ring: true, take: true })
    expect(await reply(dial, engine.id, id, 'reply-1')).toMatchObject({ t: 'voice.error', uploadId: 'reply-1', message: CLAUDE_PLUGIN_OFF })

    // Nothing was typed or prompted, and the card is there as it was, with Voice and never Clarify.
    expect(engine.ran(d, 'UserPromptSubmit')).toBe(false)
    expect(await open(d, caller, cwd)).toEqual([id])
    expect(await listAgain(dial)).toMatchObject([{ id, agentId: engine.id, act: 'v' }])
    expect(needsFrames(dial).flatMap(rowsOf).filter((each) => each.id === id && each.act !== 'v')).toEqual([])
    expect(closes(d)).toEqual([])
    expect(said(dial, id, 'ring')).toHaveLength(1)
    logHolds(d, id, engine.sessionId)
  })
})
