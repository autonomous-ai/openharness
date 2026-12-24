/** fakeEngineStop.mjs, which its JSDoc explains. */
export interface WaitingRequest { texts: string[] }
export const STOPPED_LINE: Record<'claude' | 'codex', string>
export function codexAtWork(submitted: readonly string[][], wrap: (text: string) => string[]): string[]
export function unsentAtStop(engine: 'claude' | 'codex', unsent: string): { box: string; stops: boolean }
export function messagesWaiting(): {
  add(text: string): WaitingRequest
  take(request: WaitingRequest): string[] | null
  listed(): string[][]
  sendAll(engine: 'claude' | 'codex'): void
  giveBack(): string
}
