import { createHmac, randomBytes } from 'node:crypto'
import { env } from '../../config/env.js'
import { readHookCredential } from '../../lib/hookAuth.js'

/** What the key below is for: another use of the same secret would derive another. */
const KEY_LABEL = 'harness-request-mark-v1'
const PROCESS_KEY = randomBytes(32)
let computerKey: Buffer | undefined

/**
 * The key every process of this computer derives alike, so a mark is the same after a restart (#6147). Made as the first
 * mark is, from the secret this computer already has, which is only read and not kept. Unreadable, this process has a key
 * of its own: its marks last until it ends.
 */
function keyOfComputer(): Buffer {
  if (computerKey) return computerKey
  const secret = readHookCredential(env.ADAPTER_DATA_DIR)
  if (secret === null) console.warn('[question] request marks · hook credential not readable · they last until a restart')
  return computerKey = secret === null ? randomBytes(32) : createHmac('sha256', secret).update(KEY_LABEL).digest()
}

const mark = (key: Buffer, words: string): string => createHmac('sha256', key).update(words).digest('hex').slice(0, 8)

/** A mark that tells one request from another and says nothing of its [words]: keyed, and the same in every process of this
 *  computer. It stays on this computer: on a frame only the id made with it does, whose words say which asking it is too
 *  (lib/questionController.ts questionRequestId). */
export const requestMark = (words: string): string => mark(keyOfComputer(), words)

/** [requestMark] of a choice's letters, its blanks aside: a pane breaks it at one or inside a word. */
export const lettersMark = (label: string): string => requestMark(label.replace(/\s+/g, ''))

/** [requestMark] for a mark that stands on a frame by itself (agy's, in its dialog): another once the process restarts. */
export const processMark = (words: string): string => mark(PROCESS_KEY, words)
