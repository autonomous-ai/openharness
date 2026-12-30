/**
 * Why an agent takes no words now, as the devices give it (cable/chiefSend.ts) and as Chief says it of that agent (brain/speech.ts). The one
 * place for both, and this file loads nothing. None of them asks the person to do something at a screen: always voice, never UI (chief.md).
 */
const TAKES_NONE = { en: (who: string) => `${who} can't take a message right now. Nothing sent.`, vi: (who: string) => `Lúc này ${who} chưa nhận được tin nhắn. Chưa gửi gì cả.` }
export const BLOCKED = {
  question: { reason: 'It has a question open.', ...TAKES_NONE },
  permission: { reason: "It needs permission to run a command. That can't be approved by voice.", en: (who: string) => `${who} needs permission to run a command. I can't approve it by voice.`, vi: (who: string) => `${who} cần quyền chạy một lệnh. Không thể duyệt bằng giọng nói.` },
  screen: { reason: "It can't take a message right now.", ...TAKES_NONE },
  draft: { reason: 'It already has an unsent draft, which was left alone.', en: (who: string) => `${who} already has an unsent draft. I left it alone.`, vi: (who: string) => `${who} đang có lời nhắn viết dở. Chief vẫn để nguyên.` },
} as const
/** What is said of [who] for that [reason]: undefined where it is none of these. */
export const blockedSaid = (who: string, reason: string | undefined, tongue: 'en' | 'vi'): string | undefined => Object.values(BLOCKED).find((one) => one.reason === reason)?.[tongue](who)
