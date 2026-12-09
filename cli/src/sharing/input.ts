/** The frames that change the owner's terminal: a keystroke or paste (`binary`), a resize, a scroll. */
const INPUT = new Set(['binary', 'terminal_resize', 'terminal_scroll'])

/**
 * Whether a guest's frame is input, which only a write invitation may send, inside `observer_input`. The owner's Share
 * and the guest's relay both ask this, so the two ends never disagree. Take control is an open with `takeover: true`;
 * an open with no `takeover` key is every open an older Desktop sends, and stays a read whatever the grant (#5035).
 */
export function inputFrame(type: string, payload: Record<string, unknown>): boolean {
  return INPUT.has(type) || (type === 'terminal_open' && payload.takeover === true)
}
