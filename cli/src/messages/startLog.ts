/**
 * The daemon's log line for how `harness new` went with its tab (#5656): the CLI has no log of its own, so it asks this
 * service to write one word. Only a word of this list is written, never a tab, a harness or an account, by name or id.
 */
export const START_WORDS = ['TAB_FULL', 'TAB_UNKNOWN', 'TAB_DOUBLED', 'TAB_SHARED', 'TABS_UNREADABLE', 'PANE_ADDED', 'PANE_NOT_ADDED'] as const
export type StartWord = typeof START_WORDS[number]
export const isStartWord = (value: unknown): value is StartWord => (START_WORDS as readonly unknown[]).includes(value)
export const startLogLine = (word: StartWord): string => `[agent-start] ${word}`
