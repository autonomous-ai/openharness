/**
 * Reading a typed prompt in a composer: the mechanics Claude Code's and Codex's submission readers
 * (nativeSubmission.ts) share with the core's reading for the engines not yet behind a facet
 * (lib/sessionInput.ts). Moved verbatim from sessionInput.ts, so a prompt is judged as it was before.
 */

export function visibleTerminal(value: string): string {
  return value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
}

export function normalizedTerminalText(value: string): string {
  return visibleTerminal(value).replace(/\s+/g, ' ').trim()
}

// Composer region = from the last prompt-marker line to the end (mirrors runtimeProfile.currentPaneUi).
// Marker set covers claude ❯, codex ›, cursor →. A numbered row after the marker is a dialog's, not a prompt.
export function composerRegion(capture: string): string {
  const lines = visibleTerminal(capture).split('\n')
  const idx = lines.findLastIndex((line) => {
    const marker = line.search(/[›❯→]/u)
    return marker >= 0 && !/^\s*\d+\.\s/.test(line.slice(marker + 1))
  })
  return (idx >= 0 ? lines.slice(idx) : lines).join('\n') // no marker → whole pane (safe fallback)
}

/** True while the injected prompt is still sitting un-submitted in the terminal composer. */
export function composerHolds(capture: string, content: string): boolean {
  const expected = normalizedTerminalText(content)
  return !!expected && normalizedTerminalText(composerRegion(capture)).includes(expected)
}

/** A row begins with a prompt marker: some composer is drawn, whatever it holds. */
export function composerShown(capture: string): boolean {
  return /^\s*[›❯→]/mu.test(visibleTerminal(capture))
}

/** Pictures in the box, as Claude Code and Codex record them. */
const PICTURES = /^(?:\[Image #\d+\]\s*)+$/
/** Claude Code's marks around a paste, which a message typed by Harness is (engines/claude/submission.ts). */
const PASTE_MARKS = /<\/?pasted_content id="[a-f0-9]+">/g
/** Fewer letters may end a prompt of the person's own: "does this look ok". */
const PROOF_LETTERS = 12

/**
 * Whether a turn's [prompt] is the message [sent] with what its box already held before it: pictures, or a draft. A short one
 * behind a draft is not said to be: taken for sent when it was not, its words would be lost unseen.
 */
export function sentBehind(prompt: string, sent: string): boolean {
  const plain = (text: string): string => text.replace(PASTE_MARKS, ' ').replace(/\r\n/g, '\n').trim()
  const all = plain(prompt), message = plain(sent)
  const before = all.slice(0, all.length - message.length)
  return all.endsWith(message) && (PICTURES.test(before) || (message.length >= PROOF_LETTERS && /\s$/.test(before)))
}
