/** fakeEngineStop.mjs, which its JSDoc explains. */
export interface WaitingRequest { texts: string[] }
export const STOPPED_LINE: Record<'claude' | 'codex', string>
export const CODEX_STOP_MENU: string[]
export function stopMenuPick(key: string): 'cancel' | 'back' | null
export function unsentAtStop(engine: 'claude' | 'codex', unsent: string): { box: string; stops: boolean }
export function messagesWaiting(): {
  add(text: string): WaitingRequest
  take(request: WaitingRequest): string[] | null
  sendAll(engine: 'claude' | 'codex'): void
  giveBack(): string
}
