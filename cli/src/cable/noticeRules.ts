/** Diego's rules for the notices. Clarify is on (Diego, 2026-12-02), with no wording trial run again: its line is kept so
 *  that turning it off is one line in one CLI release, against standards 1 and 2 for as long as it stands. Clarify is
 *  Claude Code's and Codex's (clarifies). Nothing sets one at run time: no setting, variable, message or file. */
export interface NoticeRules { readonly clarify: boolean }
export const NOTICE_RULES: NoticeRules = { clarify: true }

/** Whether an engine's card may have Clarify: Claude Code's (Diego, 2026-11-30) and Codex's, which works like it (Diego,
 *  2026-12-08). Still only where its route says its turn can be told (C6). */
export const clarifies = (engine: string | undefined): boolean => engine === 'claude' || engine === 'codex'
