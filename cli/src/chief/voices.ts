/**
 * The voices of the agents on LIVE (devices/harness-pro/docs/live-talk.md): an agent has one of its own and keeps it, and none is Chief's. Those that are at home in English
 * come first, a woman's and a man's in turn, each as unlike the ones before it as there is one, by pitch and colour: whoever talks with five agents tells them apart.
 */
export interface Voice {
  /** Its maker's, ElevenLabs'. */
  id: string
  name: string
  /** What brings it to the loudness of Chief's on a Pro's speaker (cable/chiefLoud.ts): measured on 2026-12-30, on a line in English and one in Vietnamese, each to half a
   *  dB. As they come they are up to 16 dB apart. */
  gain: number
}

export const VOICES: readonly Voice[] = [
  { id: 'AEW6JTgnyoPaoB9zlK3S', name: 'Sophie', gain: 0.77 },
  { id: 'sUzXYdokj3o9QQ91yPRF', name: 'Brooks', gain: 1.17 },
  { id: '2NzqTfQARqdn4tcBKTSh', name: 'Brianna', gain: 0.65 },
  { id: 'ZQe5CZNOzWyzPSCn5a3c', name: 'James', gain: 1.35 },
  { id: 'piTKgcLEGmPE4e6mEKli', name: 'Nicole', gain: 1.38 },
  { id: 'FgARTjeugpFkVodK0Ovq', name: 'Sean', gain: 1.24 },
  { id: 'vZzlAds9NzvLsFSWp0qk', name: 'Maria', gain: 1.11 },
  { id: 'yoZ06aMxZJJ28mfd3POQ', name: 'Sam', gain: 0.96 },
  { id: 'lAxf5ma5HGtzxC434SWT', name: 'Tori', gain: 0.84 },
  { id: 'RxsTyZQJnPygpas5IyzL', name: 'Kael', gain: 1.13 },
  { id: 'qmm0vRXCIew16ilYAeiI', name: 'Ally', gain: 1.35 },
  { id: 'JBFqnCBsd6RMkjVDRZzb', name: 'George', gain: 0.94 },
  { id: 'TmK7x2BFDD7TOVlR69J2', name: 'Kimmy', gain: 0.86 },
  { id: 'TX3LPaxmHKxFdv7VOQHJ', name: 'Liam', gain: 1.14 },
  { id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel', gain: 1.3 },
  { id: 'nPczCjzI2devNBz1zQrb', name: 'Brian', gain: 0.85 },
  { id: '052jzHJceQiZr7ltnY0C', name: 'Mia', gain: 0.57 },
  { id: 'IKne3meq5aSn9XLyUdCD', name: 'Charlie', gain: 1.9 },
  { id: 'EXAVITQu4vr4xnSDxMaL', name: 'Sarah', gain: 0.62 },
  { id: 'pNInz6obpgDQGcFmaJgB', name: 'Adam', gain: 0.39 },
  { id: 'aFueGIISJUmscc05ZNfD', name: 'Terra', gain: 0.87 },
  { id: 'onwK4e9ZLuTAKqWW03F9', name: 'Daniel', gain: 0.9 },
  { id: 'rzgrf9VyEb0LLa824k8Q', name: 'Piper', gain: 0.72 },
  { id: 'BSgaLWMIhbNhOCIH1apf', name: 'Erion', gain: 2.62 },
  { id: 'foH7s9fX31wFFH2yqrFa', name: 'Huyen', gain: 0.77 },
  { id: 'u8EWWYyBDfXFxHak7WM3', name: 'Nathan', gain: 0.57 },
  { id: 'yA5jrK1S9cpCAojBYyMu', name: 'Lucia', gain: 0.75 },
  { id: 'xj6X4BCUsv9oxohm1E8o', name: 'Soren', gain: 0.56 },
  { id: 'L5c6tGA8OiORYKxez5Zu', name: 'Linh', gain: 0.44 },
  { id: 'ygiXC2Oa1BiHksD3WkJZ', name: 'Mathias', gain: 1.62 },
  { id: '4RklGmuxoAskAbGXplXN', name: 'Camilla', gain: 1.11 },
  { id: 'O1CnH2NGEehfL1nmYACp', name: 'Santiago', gain: 1.06 },
  { id: 'rXOGzMiqbmjugMpzKMEx', name: 'Freya', gain: 1.95 },
  { id: 'kulszILr6ees0ArU8miO', name: 'Franco', gain: 0.9 },
  { id: 'a3AkyqGG4v8Pg7SWQ0Y3', name: 'Ngan', gain: 0.73 },
  { id: 'puBBfOSRT9Dbk3FUJQGd', name: 'Quan', gain: 0.78 },
  { id: 'h60rOzgfLmYsntfqgGu2', name: 'Sofia', gain: 1.04 },
]

/** Of a voice that is none of these, Chief's, the sound stays as it is. */
export const gainOf = (voice: string | undefined): number => VOICES.find(({ id }) => id === voice)?.gain ?? 1
