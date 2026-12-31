/**
 * Why an agent takes no words now, as the devices give it (cable/chiefSend.ts) and as Chief says it of that agent (brain/speech.ts). The one
 * place for both, and this file loads nothing. None of them asks the person to do something at a screen: always voice, never UI (chief.md).
 */
const TAKES_NONE = { en: (who: string) => `${who} can't take a message right now.`, vi: (who: string) => `Lúc này ${who} chưa nhận được tin nhắn.` }
export const BLOCKED = {
  question: { reason: 'It has a question open.', ...TAKES_NONE },
  permission: { reason: "It needs permission to run a command. That can't be approved by voice.", en: (who: string) => `${who} needs permission to run a command. I can't approve it by voice.`, vi: (who: string) => `${who} cần quyền chạy một lệnh. Không thể duyệt bằng giọng nói.` },
  screen: { reason: "It can't take a message right now.", ...TAKES_NONE },
  draft: { reason: 'It already has an unsent draft, which was left alone.', en: (who: string) => `${who} already has an unsent draft. I left it alone.`, vi: (who: string) => `${who} đang có lời nhắn viết dở. Chief vẫn để nguyên.` },
} as const
/** [who] in another [app], which is empty where nobody knows it. One of two of a name is called by its app already. */
export const inApp = (who: string, app: string, isVi = false): string => (app && !who.endsWith(` in ${app}`) ? `${who} ${isVi ? 'trong' : 'in'} ${app}` : who)
/** One in another [app] that waits for them there. What it asks can neither be read nor answered from here. */
export const waitsInApp = (name: string, app: string): string => `${inApp(name, app)} needs you. Open it to answer.`
const IN_APP = /^(?:.* in (.+)|.+) needs you\. Open it to answer\.$/u
/** One in another [app] that words from here do not get to, or of which nobody can tell that they would. */
export const unreachedInApp = (name: string, app: string): string => `I can't reach ${inApp(name, app)}, so tell it there.`
const UNREACHED = /^I can't reach (?:.* in (.+)|.+), so tell it there\.$/u
/** It is answered or told there, so nobody asks whether to send it again. */
export const isInApp = (reason = ''): boolean => IN_APP.test(reason) || UNREACHED.test(reason)
/** What is said of [who] for that [reason]: undefined where it is none of these. [isPart]: it went to others, so "Nothing sent." is not true. */
export const blockedSaid = (who: string, reason: string | undefined, tongue: 'en' | 'vi', isPart = false): string | undefined => {
  const isVi = tongue === 'vi', none = isVi ? 'Chưa gửi gì cả.' : 'Nothing sent.', not = !isPart ? none : isVi ? `Chưa gửi cho ${who}.` : `Not sent to ${who}.`
  const waits = IN_APP.exec(reason ?? '')
  if (waits) { const app = waits[1] ?? ''; return isVi ? `${not} ${inApp(who, app, isVi)} đang chờ trả lời. Mở lên để trả lời nhé.` : `${not} ${waitsInApp(who, app)}` }
  const far = UNREACHED.exec(reason ?? '')
  if (far) { const app = far[1] ?? ''; return isVi ? `${not} Không gửi được tới ${inApp(who, app, isVi)}, nói trực tiếp ở đó nhé.` : `${not} ${unreachedInApp(who, app)}` }
  const why = Object.values(BLOCKED).find((one) => one.reason === reason), said = why?.[tongue](who)
  return said && !isPart && why!.en === TAKES_NONE.en ? `${said} ${none}` : said
}
