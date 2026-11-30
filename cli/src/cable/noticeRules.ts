/** Diego's rules that are written and off: each turns on, or is dropped, by a commit that takes its line out of here.
 *  A maintainers' ask (2026-11-30), against standards 1 and 2 for as long as a line stands. Nothing sets one at run time:
 *  no setting, variable, message or file. */
export interface NoticeRules { readonly clarify: boolean; readonly typed: boolean }
export const NOTICE_RULES: NoticeRules = { clarify: false, typed: false }
