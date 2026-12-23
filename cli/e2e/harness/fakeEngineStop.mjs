// What a stop does with the messages sent while the turn ran (fakeEngine.mjs, `realStop` in its config), as seen on the real
// ones by hand, a command running and `first` then `second` sent behind it (#6050):
//
//   - Claude Code 2.1.357, Ctrl-C or Esc: the turn stops, and the waiting messages go at once as the next turn, in one request
//     that keeps each a text of its own, in order. Its box is empty.
//   - Codex 0.180.0, Esc: the same, but as one message, `first\nsecond`.
//   - Codex 0.180.0, Ctrl-C: nothing stops yet. It asks (`CODEX_STOP_MENU`), and `Cancel task` stops the turn and puts the
//     waiting messages back in its box as `first\nsecond`, unsent.
//   - With words typed in the box and not sent, at a Ctrl-C: Claude Code stops the same, and they stay there. Codex clears them
//     and does no more: its turn goes on, and what waits still does.
//
// Not drawn: the waiting messages, which the real ones show by their box while the turn runs.

/** What each says of a turn stopped. */
export const STOPPED_LINE = {
  claude: '  ⎿  Interrupted · What should Claude do instead?',
  codex: '■ Conversation interrupted - use /feedback if something went wrong',
}

/** What Codex asks at a Ctrl-C while a command runs, drawn in its box's place. */
export const CODEX_STOP_MENU = [
  '  \x1b[1mTask is still running\x1b[0m',
  '  \x1b[2mChoose what happens to the current task.\x1b[0m',
  '',
  '\x1b[36m› 1. Cancel task        Stop the current task and stay in Codex\x1b[39m',
  '  2. Run in background  \x1b[2mExit Codex and leave the task running\x1b[0m',
  '  3. Exit               \x1b[2mStop the current task and exit Codex\x1b[0m',
  '',
  '  \x1b[2menter select · esc back\x1b[0m',
]

/** What [key] does in that menu: `cancel` takes its first row, highlighted as it opens, and `back` closes it, the turn going
 *  on. Its other two rows end Codex, which no test asks for: any other key, a paste included, does nothing. */
export const stopMenuPick = (key) => key === '\r' || key === '\n' || key === '1' ? 'cancel' : key === '\x1b' ? 'back' : null

/** What a Ctrl-C does with [unsent], what the box holds as a turn runs: what it holds then, and whether the turn stops. */
export const unsentAtStop = (engine, unsent) => engine === 'claude' ? { box: unsent, stops: true } : { box: '', stops: !unsent }

/** The messages sent and not yet read, oldest first: each a request to come, its texts together. */
export function messagesWaiting() {
  let waiting = []
  return {
    /** [text] was sent: its request, to be handed to `take` when its turn comes. */
    add(text) {
      const request = { texts: [text] }
      waiting.push(request)
      return request
    },
    /** The texts [request] is read with now, or null when a stop sent them with another or gave them back. */
    take(request) {
      if (!waiting.includes(request)) return null
      waiting = waiting.filter((other) => other !== request)
      return request.texts
    },
    /** A stop that sends them all: the oldest request takes every text, one by one for Claude Code, as one for Codex. */
    sendAll(engine) {
      if (!waiting.length) return
      const texts = waiting.flatMap((request) => request.texts)
      waiting[0].texts = engine === 'codex' ? [texts.join('\n')] : texts
      waiting = [waiting[0]]
    },
    /** A stop that puts them back in the box: what it then holds. None is read any more. */
    giveBack() {
      const text = waiting.flatMap((request) => request.texts).join('\n')
      waiting = []
      return text
    },
  }
}
