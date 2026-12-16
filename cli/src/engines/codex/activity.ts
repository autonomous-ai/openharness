/** The `Messages to be submitted…` header Codex draws under its working line (#5520). It ends `(press esc to interrupt
 *  and send immediately)` too, so a pane wide enough to draw it on one line would read it as the working line. */
export const SUBMITTED_HEADER = /^• Messages to be submitted after next tool call\b/

/** Native live indicator, read only from the current footer. */
export function activity(screen: string): { label: string; indicator: string } | null {
  const lines = screen.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/\r?\n/)
  const end = lines.length
  for (let i = end - 1; i >= Math.max(0, end - 16); i--) {
    const line = lines[i].trim()
    if (SUBMITTED_HEADER.test(line)) continue
    // Codex draws its status after the `)`: `· Running hook`, `· 1 background terminal running · /ps to …`, cut at the
    // pane's edge anywhere, `)…` one column wider than the line (#5520).
    const match = /^[•◦⠁-⣿]\s+(.{1,60}?)\s+\([^\n]*\besc to interrupt\b[^\n]*\)(?: ?[·…][^\n]*)?\s*$/i.exec(line)
    if (match) return { label: match[1].trim().replace(/…/g, '...'), indicator: line }
  }
  return null
}
