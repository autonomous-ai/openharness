/** Stub: the change is in the next commit. */
export const MAX_VOICE_SLOTS = 10
export const SLOT_LEASE_MS = 30_000
export const SLOT_RENEW_MS = 10_000

export interface VoiceSlotStore {
  hold(userId: string, id: string, limit?: number): Promise<boolean>
  drop(userId: string, id: string): Promise<unknown>
}

export function useSharedVoiceSlots(_store: VoiceSlotStore | null): void {}

export async function takeVoiceSlot(_userId: string): Promise<(() => void) | null> {
  return () => {}
}
