/**
 * Somebody who builds shelves, and what they had told their agents about them before Chief was there: old sessions of Claude Code and Codex on their computers, and
 * the model that reads them (devices/harness-pro/docs/decision-model.md). All of it is made up.
 */
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { prompt } from '../../src/chief/brain/prompts.js'
import type { StoryMind } from './chiefMind.js'
import type { ChiefWorld, Desk } from './chiefWorld.js'
import { until, type IsolatedDaemon } from './daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const MINUTE = 60_000
export type Line = Record<string, unknown>
/** The one shelf that they wanted in neither. */
export const NEITHER = 50
/** What they once decided: an agent has cut shelf [n], and they say which wood. Every third is pine. */
export const wood = (n: number): string => (n === NEITHER ? 'Neither' : n % 3 ? 'Oak' : 'Pine')
export const asked = (n: number): string => `Shelf ${n} is cut and sanded. Oak, or pine?`
export const answered = (n: number): string => `${wood(n)} for shelf ${n}.`
/** The session's id, the same wherever a copy of it lies. */
export const uuid = (n: number): string => `0b1c2d3e-0000-4000-8000-${String(n).padStart(12, '0')}`

/** Old sessions, written where the engines of [daemon]'s computer keep theirs. */
export class Shelf {
  constructor(private readonly daemon: IsolatedDaemon, private readonly from: number) {}
  private put(root: string, path: string, lines: Line[], last: number): void {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
    utimesSync(file, new Date(last), new Date(last))
  }
  private at(minute: number): string { return new Date(this.from + minute * MINUTE).toISOString() }
  /** One of Claude Code's, with the shelves [ns], and between them what no person says. */
  claude(session: number, ns: number[], day: number, noise: Line[] = []): void {
    const start = day * 24 * 60, base = { isSidechain: false, userType: 'external', cwd: '/Users/kim/work/garden', version: '2.1.300', gitBranch: 'main', sessionId: uuid(session) }
    const lines = ns.flatMap((n, i): Line[] => [
      { ...base, type: 'assistant', message: { type: 'message', role: 'assistant', content: [{ type: 'text', text: asked(n) }] }, timestamp: this.at(start + 2 * i) },
      ...noise.map((one) => ({ ...base, ...one, timestamp: this.at(start + 2 * i) })),
      { ...base, type: 'user', message: { role: 'user', content: answered(n) }, timestamp: this.at(start + 2 * i + 1) },
    ])
    this.put(this.daemon.env.CLAUDE_PROJECTS_DIR!, `-Users-kim-work-garden/${uuid(session)}.jsonl`, lines, this.from + (start + 2 * ns.length) * MINUTE)
  }
  /** One of Codex's; [source] `exec` is a script's. */
  codex(session: number, ns: number[], day: number, source = 'cli'): void {
    const start = day * 24 * 60, item = (minute: number, payload: Line, type = 'response_item'): Line => ({ timestamp: this.at(minute), type, payload })
    const says = (minute: number, role: string, text: string): Line => item(minute, { type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }] })
    this.put(this.daemon.env.CODEX_HOME!, `sessions/2026/12/01/rollout-2026-12-01T09-00-00-${uuid(session)}.jsonl`, [
      item(start, { id: uuid(session), cwd: '/Users/kim/work/kitchen', source }, 'session_meta'),
      ...ns.flatMap((n, i) => [says(start + 2 * i, 'assistant', asked(n)), says(start + 2 * i + 1, 'user', answered(n))]),
    ], this.from + (start + 2 * ns.length) * MINUTE)
  }
}
export const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i)

/** The model that reads what they typed: a shelf's wood is a decision, or neither of them, everything else settles nothing. [shown]: all that it was shown. */
export function reads(world: ChiefWorld, story: StoryMind, shown: string[]): void {
  const [ASK, SPEAKS, ANSWERS] = [prompt('past-ask'), prompt('past-speaks'), prompt('past-answers')]
  world.relay.mind = (look) => {
    const { system } = look.request
    if (system !== ASK && system !== SPEAKS && system !== ANSWERS) return story.mind(look)
    shown.push(look.asked)
    const [, its, of] = /The person now wrote:\n\| (Oak|Pine|Neither) for shelf (\d+)/.exec(look.asked) ?? []
    if (system === ANSWERS) return [JSON.stringify({ settles: 'They say which wood.', answer: its === 'Neither' ? 'own' : its === 'Pine' ? '2' : '1' })]
    // The one that told of this shelf, whatever came after it.
    if (system === SPEAKS) return [JSON.stringify({ message: Number(new RegExp(`The agent, (\\d+) \\([^)]*\\):\\n\\| Shelf ${of} `).exec(look.asked)?.[1] ?? 0), part: `Shelf ${of} is cut and sanded.`, does: its ? 'changes' : 'nothing' })]
    const n = /The agent wrote:\n\| Shelf (\d+)/.exec(look.asked)?.[1]
    return [JSON.stringify({ question: `Which wood for shelf ${n}?`, options: ['Oak', 'Pine'], agent: 0, facts: ['Both are in the yard'], kind: 'design' })]
  }
  world.relay.says = (system, told) => {
    const step = (['past-who', 'think-proposes'] as const).find((name) => prompt(name) === system)
    if (step) shown.push(told)
    return step && { 'past-who': /for shelf \d/.test(told) ? 'person' : 'program', 'think-proposes': 'a' }[step]
  }
}
export const past = (world: ChiefWorld, desk?: Desk) => world.decisions(desk).filter(({ imported }) => imported)

/** An agent asks something of today: what Chief would take, and whose pick that is. */
export async function pickOf(world: ChiefWorld, story: StoryMind, agent: string, n: number, desk?: Desk): Promise<{ by: string; pick: number }> {
  const spoken = `Shelf ${n} is new. Oak, or pine?`
  story.brings.push({ when: `Shelf ${n} is new`, open: { kind: 'design', topic: `Shelf ${n}`, question: `Which wood for shelf ${n}?`, options: ['Oak', 'Pine'], pick: 0, spoken } })
  await world.says(agent, spoken, desk)
  const id = await until('it to wait', () => world.decisions().find(({ question, imported }) => !imported && question === `Which wood for shelf ${n}?`)?.id ?? null, 45_000, 20)
  await sleep(1_500)
  const { by, pick } = world.decisions().find((one) => one.id === id)!
  return { by, pick }
}

/** The other computer is on again, and Chief goes on where it was: ten minutes later, or with its next start, which is now. On a busy computer the two may not have found
 *  each other by then, and it starts once more. */
export async function goesOn(world: ChiefWorld, what: string, is: () => boolean): Promise<void> {
  for (let left = 5; ; left--) {
    await sleep(3_000)
    const [pid] = world.chiefPids().chief
    if (pid) process.kill(pid, 'SIGKILL')
    try { return void await until(what, () => is() || null, 45_000, 50) } catch (error) { if (!left) throw error }
  }
}
