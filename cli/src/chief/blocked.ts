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
/** One in another [app] that waits for them there. What it asks can neither be read nor answered from here. */
export const waitsInApp = (name: string, app: string): string => `${name} in ${app} needs you. Open it to answer.`
const IN_APP = /^.* in (.+) needs you\. Open it to answer\.$/u
/** One in another [app] that words from here do not get to, or of which nobody can tell that they would. */
export const unreachedInApp = (name: string, app: string): string => `I can't reach ${name} in ${app}, so tell it there.`
const UNREACHED = /^I can't reach .* in (.+), so tell it there\.$/u
/** It is answered or told there, so nobody asks whether to send it again. */
export const isInApp = (reason = ''): boolean => IN_APP.test(reason) || UNREACHED.test(reason)
/** What is said of [who] for that [reason]: undefined where it is none of these. */
export const blockedSaid = (who: string, reason: string | undefined, tongue: 'en' | 'vi'): string | undefined => {
  const app = IN_APP.exec(reason ?? '')?.[1]
  if (app) return tongue === 'vi' ? `Chưa gửi gì cả. ${who} trong ${app} đang chờ trả lời. Mở lên để trả lời nhé.` : `Nothing sent. ${waitsInApp(who, app)}`
  const far = UNREACHED.exec(reason ?? '')?.[1]
  if (far) return tongue === 'vi' ? `Chưa gửi gì cả. Không gửi được tới ${who} trong ${far}, nói trực tiếp ở đó nhé.` : `Nothing sent. ${unreachedInApp(who, far)}`
  return Object.values(BLOCKED).find((one) => one.reason === reason)?.[tongue](who)
}
