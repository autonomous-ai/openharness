/** Diego's rules for the notices. Clarify is on (Diego, 2026-12-02), with no wording trial run again: its line is kept so
 *  that turning it off is one line in one CLI release, against standards 1 and 2 for as long as it stands. Clarify is
 *  Claude Code's alone (C6). Nothing sets one at run time: no setting, variable, message or file. */
export interface NoticeRules { readonly clarify: boolean }
export const NOTICE_RULES: NoticeRules = { clarify: true }
