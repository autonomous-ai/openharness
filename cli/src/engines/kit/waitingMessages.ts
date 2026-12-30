/**
 * What is done with the messages that waited in an engine as a switch ended it (#6398), whatever engine it was: which are sent
 * again to the next one, and which are said to be lost. In doubt all of them are lost: a message sent twice, or another in its
 * place, is worse than one said to be missing.
 */

/** What is sent again at most. */
const MESSAGES_MAX = 20
export const BYTES_MAX = 64 * 1024
/** What may wait at once, to be followed at all. */
export const WAITING_MAX = 1_000
/** The place of a picture, which no record of the words has. */
const PICTURE = /\[Image #\d+\]/
/** One that isn't the person's own, as Claude Code marks it (hook/notify.mjs): only the person's are sent again. */
const RELAYED = /^\s*(?:(?:\[[^\]\n]{1,200}\]\s*)?<(?:channel|wake|relay|[a-z]+(?:-[a-z]+)+)[\s>]|\[Cross-session )/
/** One of the engine's own commands, a path not being one, or a shell's. */
const COMMAND = /^\s*(?:\/[\w:.-]+(?:\s|$)|!)/

/** What waits, in order, or `lost` where that can't be told. `command`: one of the engine's own waited too. */
export type Waiting = { messages: string[]; lost?: never; command?: true } | { messages?: never; lost: true; command?: true }

/** Of [queue], in order; null: one whose words aren't known. [begun]: none of these is sent again, as they left it. [plain]: the
 *  words as the person has them. */
export function toldOf(queue: readonly (string | null)[], begun: ReadonlySet<string> = new Set(), plain = (words: string): string => words): Waiting {
  const messages: string[] = []
  // Before anything of a long one is looked at.
  const isShort = queue.reduce((sum, words) => sum + Buffer.byteLength(words ?? ''), 0) <= BYTES_MAX
  let lost = !isShort, command = false
  for (const words of queue) {
    if (words === null || PICTURE.test(words)) { lost = true; continue }
    // A mark or a command is one also as a paste, once its tag is off.
    const text = isShort ? plain(words) : words
    if (begun.has(text.trim()) || RELAYED.test(text)) { lost = true; continue }
    if (COMMAND.test(text)) command = true
    else messages.push(text)
  }
  lost ||= messages.length > MESSAGES_MAX
  return { ...(lost ? { lost: true as const } : { messages }), ...(command ? { command: true as const } : {}) }
}
