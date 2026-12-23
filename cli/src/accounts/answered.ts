/**
 * A question to a disk that may not answer, as a network volume whose computer is off. Nothing can end one, and each holds
 * one of the process's four file threads until the system gives up, which is minutes: so all that the accounts ask of a
 * folder that may be on one is asked here. Two at most are under way, whoever asks, and one at most of a volume, so that a
 * dead one holds one and the next is there for every other folder. Whoever asks waits only so long, and what did not
 * answer is not asked again until it has. With two that don't, the rest is refused too until one has: the process goes on.
 * No answer is never taken for a folder that is gone: it rejects, and who asks keeps what was known.
 */
import { readlink, stat } from 'node:fs/promises'
import { join, parse, resolve, sep } from 'node:path'
import { folderRoot, SLOTS } from '../lib/folderCheck.js'
import { errorKind } from '../lib/log.js'
import { within } from '../lib/pathContainment.js'
import { systemRoot } from '../lib/windows/powershell.js'

/** How long a disk is waited for, with the event loop free. */
export const LOOK_MS = 2_000
/** That wait is this many short ones in a row: a hold of the loop, in which no answer can be read, uses up one of them
 *  and not the disk's whole time. */
const TICK_MS = 100
/** A disk is waited for longer while the process's file threads are all taken, as right after a start: the wait for a
 *  thread is not the disk's. This long in all, counted by the short waits, so a hold of the loop hardly counts. */
const BUSY_MS = 10_000
/** By the clock, holds and all, no longer wait begins after this: a loop held again and again would stretch `BUSY_MS` to
 *  minutes. Over `BUSY_MS`, so that one long hold still leaves the disk its longer wait. */
const LAST_LOOK_MS = 15_000
/** The computer's own disk answers within this when a thread is free. */
const AT_ONCE_MS = 100
/** More links than this on one way are a circle. */
const LINKS_MAX = 40
const PLAIN_MS = 1_000
const PLAIN_MAX = 1_000

/** `silent`: its time is over, and it has not answered. */
interface Question { place: string; silent?: true }
const held = new Set<Question>()
const waiting: (() => void)[] = []

/** What [ask] answers of [path], asked one thing after another. Rejects with `ETIMEDOUT` once its time is over, or at once
 *  for a place that has not answered yet. */
export async function answered<T>(path: string, ask: () => Promise<T>): Promise<T> {
  return answeredAt(await leadsTo(path), ask)
}

/** The same for a [place] known to have no link on its way: following one takes a question for each folder in it. [late] is
 *  given what is answered after its time. */
export async function answeredAt<T>(place: string, ask: () => Promise<T>, late?: (answer: T) => void): Promise<T> {
  return inTime(await turn(place), ask, late)
}

async function inTime<T>(question: Question, ask: () => Promise<T>, late?: (answer: T) => void): Promise<T> {
  const asked = started(ask).finally(() => over(question))
  const began = performance.now()
  let ticks = 0
  let timer: NodeJS.Timeout | undefined
  const look = (done: () => void, left = LOOK_MS / TICK_MS): void => {
    timer = setTimeout(() => {
      ticks++
      if (left > 1) look(done, left - 1)
      else done()
    }, TICK_MS)
  }
  const tooLong = new Promise<never>((_, reject) => {
    // Judged once the loop has polled: held past the time, it runs its timers before it sees an answer that is there.
    const wait = (): void => look(() => setImmediate(() => { void judge() }))
    const judge = async (): Promise<void> => {
      const busy = held.has(question) && ticks * TICK_MS < BUSY_MS && performance.now() - began < LAST_LOOK_MS && await isBusy(look)
      clearTimeout(timer)
      if (!held.has(question)) return
      if (busy) return wait()
      const waited = performance.now() - began
      // Held is how late the timers were: a computer that slept meanwhile counts too.
      console.log(`[accounts] disk given up on · waited ${Math.round(waited)} ms · loop held ${Math.round(waited - ticks * TICK_MS)} ms`)
      question.silent = true
      letGo()
      asked.then(late, () => {})
      reject(noAnswer())
    }
    wait()
  })
  try { return await Promise.race([asked, tooLong]) } finally { clearTimeout(timer) }
}

/** What [ask] answers, and a throw as it is called as a rejection: the turn is already held, and only the promise's end gives
 *  it back. Started at once, as a disk question is. Such a throw is a bug in who asks, so it is logged; a rejection is the
 *  disk's answer. Only its kind: the message may name a path. */
function started<T>(ask: () => Promise<T>): Promise<T> {
  try { return ask() } catch (error) {
    console.log(`[accounts] disk question threw at once · ${errorKind(error)}`)
    return Promise.reject(error)
  }
}

/** Whether the process's file threads are all taken. They are given in turn, so once the computer's own disk, asked now,
 *  has answered, whatever was asked before had its thread. Waited for by [look], so its time counts to `BUSY_MS`. A hold
 *  of the loop meanwhile reads as taken, each time: the disk is then waited for again. */
async function isBusy(look: (done: () => void) => void): Promise<boolean> {
  const began = performance.now()
  await Promise.race([stat(process.platform === 'win32' ? systemRoot() : '/').catch(() => {}), new Promise<void>((done) => look(done))])
  return performance.now() - began > AT_ONCE_MS
}

/** Closes [file], which asks its disk too: nobody waits for one that doesn't answer, and it is closed once it has. */
export async function close(place: string, file: { close(): Promise<void> }): Promise<void> {
  try { await answeredAt(place, () => file.close()) } catch (error) {
    if (isNoAnswer(error)) turn(place, true).then((question) => inTime(question, () => file.close())).catch(() => {})
  }
}

/** [place]'s turn to be asked. Rejects when there is none until a disk answers; [patient] waits for that. */
async function turn(place: string, patient = false): Promise<Question> {
  const root = volumeOf(place)
  for (;;) {
    const same = [...held].filter((each) => each.place === root || within(each.place, root))
    if (!patient && (same.some(({ silent }) => silent) || [...held].filter(({ silent }) => silent).length === SLOTS)) throw noAnswer()
    if (!same.length && held.size < SLOTS) break
    await new Promise<void>((go) => { waiting.push(go) })
  }
  const question = { place: root }
  held.add(question)
  return question
}

function over(question: Question): void {
  held.delete(question)
  letGo()
}
function letGo(): void { for (const go of waiting.splice(0)) go() }

/** What answers or not as one: another volume whole, by its name, and on the computer's own disk each path for itself, as a
 *  folder there may be another volume's. */
function volumeOf(place: string): string {
  if (process.platform !== 'win32') return /^\/(?:Volumes|mnt|(?:run\/)?media\/[^/]+)\/[^/]+/.exec(place)?.[0] ?? place
  const root = folderRoot(place)
  return root === folderRoot(systemRoot()) ? place : root
}

/** Folders that were no link a moment ago: a thousand links into one folder ask for the way there once. */
const plain = new Set<string>()
let plainSince = 0

/** Where [path] leads by every link on its way. Each is asked for by where it is itself: the folder here that leads to a
 *  dead volume answers, and only what is there doesn't. */
export async function leadsTo(path: string): Promise<string> {
  const whole = resolve(path)
  let at = parse(whole).root, links = 0
  const names = whole.slice(at.length).split(sep)
  if (performance.now() - plainSince > PLAIN_MS || plain.size > PLAIN_MAX) {
    plain.clear()
    plainSince = performance.now()
  }
  while (names.length) {
    const next = join(at, names.shift()!)
    const text = plain.has(next) ? null : await answeredAt(next, () => readlink(next)).catch((error) => {
      if (isNoAnswer(error)) throw error
      return null // No link, or nothing: the question itself says so.
    })
    if (text === null) {
      plain.add(next)
      at = next
    } else if (++links > LINKS_MAX) return whole
    else {
      const target = resolve(at, text)
      at = parse(target).root
      names.unshift(...target.slice(at.length).split(sep))
    }
  }
  return at
}

export const noAnswer = (): Error => Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' })
export const isNoAnswer = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ETIMEDOUT'
