/**
 * Whom an order is for, as a reading takes it: each order of orderCases.ts once with the agent it is for picked, and once with one that it is likely to be taken for.
 *
 *   npx tsx src/chief/brain/testing/orderScore.ts <file> <name>    a reading (`Reads`), by its file, from here or from the folder one is in, and its name
 *   npx tsx src/chief/brain/testing/orderScore.ts --names          what the rules by names make of the same, without a model
 *
 * The rules by names, on 2026-12-30: of 251 wrong ones 42 would go (17%), and of 193 right ones they are asked about 78 (40%). `--names` can go with those rules.
 *
 * `--at 0.8`: at which bar each kind is counted and what is wrong is written out. `--only misheard`: one kind. `--all`: every order with its chance.
 */
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { Book } from '../../shared/book.js'
import { openDecisions } from '../decisions.js'
import { openDelivery, type Turn } from '../deliver.js'
import type { LookAccess } from '../reason.js'
import { FakeDevices, FakeReader, folder } from './fakes.js'
import { KINDS, type Kind, type Known, type Line, ORDER_CASES, type OrderCase } from './orderCases.js'

export interface Order { said: string; talk: readonly Line[]; agents: readonly Known[]; picked: Known }
/** How likely [picked] is the one they mean, 0 to 1. Undefined: it told nothing, so they are asked. */
export type Reads = (order: Order, access: LookAccess, signal: AbortSignal) => Promise<number | undefined>
export interface Picked { of: OrderCase; picked: string; isRight: boolean; chance: number; isSilent?: true }

export const BARS = [0.5, 0.6, 0.7, 0.8, 0.9, 0.95]
const AT_ONCE = 8, NONE: LookAccess = { baseUrl: '', model: '', key: async () => '' }

/** Every order with each that is picked for it. */
export async function readAll(reads: Reads, cases: readonly OrderCase[] = ORDER_CASES, access: LookAccess = NONE): Promise<{ all: Picked[]; took: number[] }> {
  const left = cases.flatMap((of) => [...(of.means === null ? [] : [{ of, picked: of.means, isRight: true }]), ...of.wrong.map((picked) => ({ of, picked, isRight: false }))]).map((one, at) => ({ ...one, at }))
  const all: Picked[] = [], took: number[] = []
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const { at, ...pick } = one, { said, talk, agents } = pick.of, since = Date.now()
      const chance = await reads({ said, talk, agents, picked: agents.find(({ name }) => name === pick.picked)! }, access, new AbortController().signal).catch(() => undefined)
      took.push(Date.now() - since)
      all[at] = { ...pick, chance: chance ?? 0, ...(chance === undefined && { isSilent: true }) }
    }
  }))
  return { all, took: took.sort((a, b) => a - b) }
}
/** Of [all], at [bar]: the wrong ones that would go, and the right ones that they would be asked about. */
export const at = (all: readonly Picked[], bar: number): { wrong: Picked[]; right: Picked[] } => ({ wrong: all.filter(({ isRight, chance }) => !isRight && chance >= bar), right: all.filter(({ isRight, chance }) => isRight && chance < bar) })

const part = (n: number, of: number): string => `${n} of ${of} (${of ? Math.round((n / of) * 100) : 0}%)`
const written = ({ of: { kind, tongue, said, talk, means }, picked, chance, isSilent }: Picked): string => `  ${isSilent ? 'none' : chance.toFixed(2)}  ${kind}, ${tongue}: ${talk.map((line) => ('they' in line ? `"${line.they}"` : `Chief: "${line.chief}"`)).join(' ')}${talk.length ? ' ' : ''}"${said}" → ${picked}${picked === means ? '' : `, and it is for ${means ?? 'nobody of these'}`}`
export function told({ all, took }: Awaited<ReturnType<typeof readAll>>, { bar = 0.8, isAll = false } = {}): string {
  const right = all.filter((one) => one.isRight), wrong = all.filter((one) => !one.isRight), silent = all.filter((one) => one.isSilent).length, found = at(all, bar)
  return [
    `${new Set(all.map(({ of }) => of)).size} orders: ${right.length} times with the right one picked, ${wrong.length} times with a wrong one.${silent ? ` ${silent} without an answer: they are asked.` : ''} ${took[took.length >> 1] ?? 0} ms in the middle, ${took.at(-1) ?? 0} ms at most.`,
    '', 'bar    a wrong one goes      a right one is asked about',
    ...BARS.map((one) => { const is = at(all, one); return `${one.toFixed(2)}   ${part(is.wrong.length, wrong.length).padEnd(20)}  ${part(is.right.length, right.length)}` }),
    '', `At ${bar}, by kind:`,
    ...KINDS.flatMap((kind) => { const its = all.filter(({ of }) => of.kind === kind), is = at(its, bar), n = its.filter((one) => one.isRight).length; return its.length ? [`  ${kind.padEnd(16)}  ${part(is.wrong.length, its.length - n).padEnd(20)}  ${n ? part(is.right.length, n) : '–'}`] : [] }),
    '', `Wrong ones that would go at ${bar}:`, ...found.wrong.map(written), '', `Right ones that they would be asked about at ${bar}:`, ...found.right.map(written),
    ...(isAll ? ['', 'All:', ...all.map((one) => `${one.isRight ? 'right' : 'wrong'}${written(one)}`)] : []),
  ].join('\n')
}

/** What code makes of it by names (deliver.ts): 1, it goes, or 0, they are asked. No model and no gate. */
export const byNames: Reads = async ({ said, talk, agents, picked }) => {
  const reader = new FakeReader(), decisions = await openDecisions({ book: new Book(folder()), reader, model: 'm', log: () => {} }), devices = new FakeDevices()
  try {
    const all = agents.map((one) => {
      const agent = reader.add(one.name)
      if (one.wrote) reader.write(agent, 'person', one.wrote.words)
      if (one.said) reader.write(agent, 'agent', one.said)
      return agent
    })
    const last = talk.at(-1), before = last && 'chief' in last ? last.chief : '', ordered = talk.flatMap((line) => ('they' in line ? [line.they] : [])).at(-1)
    const turn = {
      heard: said, before, signal: new AbortController().signal, sent: [], done: new Map(), step: '', about: all.filter(({ name }) => before.includes(name)).map(({ id }) => id),
      ...(before.endsWith('?') && ordered && { earlier: ordered }),
    } as unknown as Turn
    return (await openDelivery({ reader, decisions, devices }).tell(turn, { agents: [picked.name], message: said, words: said })).ok ? 1 : 0
  } finally { decisions.stop() }
}

async function main(): Promise<void> {
  const { values, positionals: [file, name] } = parseArgs({ allowPositionals: true, options: { names: { type: 'boolean' }, at: { type: 'string', default: '0.8' }, only: { type: 'string' }, all: { type: 'boolean', default: false } } })
  const cases = ORDER_CASES.filter(({ kind }) => values.only === undefined || kind === values.only as Kind), show = { bar: Number(values.at), isAll: values.all }
  if (!cases.length) throw new Error(`no such kind: ${values.only}. There are: ${KINDS.join(', ')}`)
  if (values.names) return console.log(told(await readAll(byNames, cases), show))
  if (!file || !name) throw new Error('the file of a reading and its name, or --names')
  const path = [resolve(file), resolve(dirname(fileURLToPath(import.meta.url)), file)].find((one) => existsSync(one)), reads = path && (await import(pathToFileURL(path).href) as Record<string, unknown>)[name]
  if (typeof reads !== 'function') throw new Error(`no reading "${name}" in ${file}`)
  const { rehearsalModel } = await import('./rehearse.js')
  console.log(told(await readAll(reads as Reads, cases, await rehearsalModel()), show))
}

if (process.argv[1] && /[\\/]orderScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
