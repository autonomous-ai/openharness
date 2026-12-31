/** Why words were not said, as safe to log as `NoKey`: [code] is what a log line shows of it (`errorKind`). */
export class VoiceFailed extends Error {
  /** [until]: the day's allowance is used up, and until then nothing is asked for (usedUp.ts). */
  constructor(message: string, readonly code: string, readonly until?: number) { super(message) }
}
