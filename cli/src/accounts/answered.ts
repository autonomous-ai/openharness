/**
 * A question to a disk that may not answer, as a network volume whose computer is off. Nothing can end one, and each holds
 * one of the process's four file threads, whoever it is for: so it is waited for only so long, and not asked again until
 * it has an answer.
 */
import { within } from '../lib/pathContainment.js'

/** How long one question is waited for. */
export const LOOK_MS = 2_000
/** One for all who ask: a path that did not answer one of them is not asked by the others. */
const silent = new Set<string>()

/** What [ask] answers of [path]. Rejects with `ETIMEDOUT` after LOOK_MS, and at once for that path, and all that is below
 *  it, until it has answered: [late] is given what it answers then. */
export async function answered<T>(path: string, ask: () => Promise<T>, late?: (answer: T) => void): Promise<T> {
  for (const each of silent) if (within(each, path)) throw noAnswer()
  const asked = ask()
  let timer: NodeJS.Timeout | undefined
  const over = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      silent.add(path)
      asked.finally(() => { silent.delete(path) }).then(late, () => {})
      reject(noAnswer())
    }, LOOK_MS)
  })
  try { return await Promise.race([asked, over]) } finally { clearTimeout(timer) }
}

const noAnswer = (): Error => Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' })
export const isNoAnswer = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ETIMEDOUT'
