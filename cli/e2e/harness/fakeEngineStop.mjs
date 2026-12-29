// What a stop does with the messages sent while the turn ran (fakeEngine.mjs, `realStop` in its config), as seen on the real
// ones by hand, a command running and `first` then `second` sent behind it (#6050, #6069):
//
//   - Claude Code 2.1.357, Ctrl-C or Esc: the turn stops, and the waiting messages go at once as the next turn, in one request
//     that keeps each a text of its own, in order. Its box is empty.
//   - Codex 0.175.0 and 0.180.0, started with `--no-daemon` as Harness starts it, Esc: the same, but as one message,
//     `first\nsecond`. Ctrl-C: the turn stops, and they are back in its box as `first\nsecond`, unsent.
//   - With words typed in the box and not sent: Claude Code stops the same at a Ctrl-C, and Codex at an Esc, and they stay there.
//     A Ctrl-C has Codex clear them and do no more: its turn goes on, and what waits still does.
//
// The Stop reads the screen of both before its key, so each stand-in draws its working line, and Codex's what waits under it
// (`codexAtWork`), which its key is chosen by (engines/codex/submissionPolicy.ts). Claude Code's own queue chooses none: not drawn.

/** What each says of a turn stopped. */
export const STOPPED_LINE = {
  claude: '  ⎿  Interrupted · What should Claude do instead?',
  codex: '■ Conversation interrupted - use /feedback if something went wrong',
}

/** What Claude Code draws over its box while a turn runs, as in engines/claude/__fixtures__/stop-draft-*.txt. */
export const CLAUDE_AT_WORK = ['\x1b[38;5;174m·\x1b[39m \x1b[38;5;180mVibing…\x1b[38;5;174m \x1b[38;5;248m(4s · ↓\x1b[39m \x1b[38;5;248m5 tokens)\x1b[39m', '']

/**
 * What Codex draws over its box while a turn runs, as in engines/codex/__fixtures__/stop-*.txt: its working line, and under it
 * [submitted], the messages waiting for the turn's next step, each as its rows. [wrap] fits their header to the pane. The
 * spinner and the seconds animate in the real one; only the words count.
 */
export const codexAtWork = (submitted, wrap) => ['\x1b[2m•\x1b[0m \x1b[2mWorking\x1b[0m \x1b[2m(1s • \x1b[0;1mesc\x1b[0;2m to interrupt)\x1b[0m', '',
  ...submitted.length ? wrap('Messages to be submitted after next tool call (press esc to interrupt and send immediately)')
    .map((part, i) => `${i ? ' ' : '\x1b[2m•\x1b[0m'} ${part}`) : [],
  ...submitted.flat()]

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
    /** Each as Codex lists it under its working line. */
    listed: () => waiting.map((request) => request.texts.join('\n').split('\n').map((row, i) => `\x1b[2m  ${i ? ' ' : '↳'} ${row}\x1b[0m`)),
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
