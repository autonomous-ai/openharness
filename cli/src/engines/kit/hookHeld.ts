/**
 * A hook preparation that cannot go ahead, and why. A leaf module that imports nothing, so the Windows file helpers
 * (windowsFiles.ts) can throw it without an import cycle through nativeHookFiles.ts, which re-exports it.
 */
export class HookPreparationHeld extends Error {
  /**
   * What holds it, as a sentence's end: the message without its "is waiting" prefix (hookRemovalOutcome.ts). Fixed
   * words, so a log line names a hold by them; architecture.hookHolds.spec.ts keeps every hold built from literals.
   */
  readonly hold: string
  /**
   * The settings file another program changed under the preparation, by its name and never its path: a new preparation,
   * from a fresh read, may go ahead (hookSettings.ts). Unset for every other reason, which a new one would only meet again.
   */
  changed?: string
  constructor(detail: string) { super(`Hook preparation is waiting: ${detail}`); this.name = 'HookPreparationHeld'; this.hold = detail }
}

/**
 * The notify.mjs every hook line runs is not there. A line naming it was installed anyway, and Codex's SessionStart then
 * failed at every start, so the agent never bound and nothing said why (a lean build, end to end, 2026-11-11). Where it
 * should be is a held create's to say (hooksHeldDetail.ts), never the log's.
 */
export class HookScriptMissing extends HookPreparationHeld {
  constructor() { super("notify.mjs is missing, so no hook of Harness's could run"); this.name = 'HookScriptMissing' }
}
