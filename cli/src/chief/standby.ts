/**
 * What Chief says most, and what it must be able to say while the voice service or the model is away. The devices make each of these
 * once, while the voice works, for the voice they have and in both languages, and keep the sound on this computer. The one place for them:
 * the brain says these very texts (speech.ts), and this file loads nothing but another such one.
 *
 * None of them is an answer to what Chief asks, nor settles anything: another Chief may stand in the same office, with its microphone open.
 * "Okay.", which each said as an order went, was the yes to what the next had just asked (2026-12-29). So each is what a helper says to whom
 * it helps, and a Chief is told from a person by it (brain/room.ts `withoutChiefs`, brain/otherChief.spec.ts). A word or two may be anybody's,
 * and so may some of the others (ANYBODYS): those do no harm where they are heard.
 */
import { listenedOutTexts, usedUpTexts } from './usedUp.js'

type Said = Record<'en' | 'vi', string>

/** What the devices say by themselves, with Chief's voice service away: from the sound this computer keeps (cable/chiefPro.ts). */
export const OUT: Said = { en: "[sorry] I've lost my connection. I'll tell you when I'm back.", vi: '[sorry] Mất kết nối rồi. Có lại là báo ngay nhé.' }

/** When there is no thinking. */
export const AWAY = {
  /** They had asked something: it is answered once the model is back, by itself. */
  away: { en: "[sorry] I can't think right now. I'll tell you once I'm back.", vi: '[sorry] Giờ chưa trả lời được. Có lại là báo ngay nhé.' },
  down: { en: "[sorry] I can't think right now. Ask me again in a minute.", vi: '[sorry] Giờ chưa trả lời được. Một phút nữa hỏi lại nhé.' },
  /** What they said was not made out, as nobody who could is in reach. */
  deaf: { en: "[sorry] I can't hear you right now. Try again in a minute.", vi: '[sorry] Giờ chưa nghe được. Một phút nữa nói lại nhé.' },
  /** Their own model for talking failed: nothing went to ours in its place (part 9). Said once; after it, `down`. */
  theirsDown: { en: "[sorry] I can't use your Talk model right now.", vi: '[sorry] Hiện không dùng được mô hình Talk.' },
  /** An answer or an order that code alone could not carry out. */
  /** The model's server is not reached at all. No word of saying it again: that would come to nothing as well. */
  offline: { en: "[concerned] I'm offline just now.", vi: '[concerned] Chief đang mất mạng.' },
  offlineUnsent: { en: "[concerned] I'm offline just now. Nothing was sent.", vi: '[concerned] Chief đang mất mạng. Chưa gửi gì cả.' },
  /** Again, where that was the last they heard. */
  still: { en: "[sorry] I still can't think.", vi: '[sorry] Vẫn chưa trả lời được.' },
  stillUnsent: { en: '[sorry] That is not sent either.', vi: '[sorry] Câu này cũng chưa gửi được.' },
  unsentAway: { en: "[sorry] That is not sent. [concerned] I can't think right now.", vi: '[sorry] Chưa gửi được. Giờ chưa nghĩ được gì.' },
} as const satisfies Record<string, Said>

export const SHORT = {
  nothing: { en: '[cheerful] Nothing needs you right now.', vi: '[cheerful] Hiện không có gì cần quyết.' },
  noneLeft: { en: '[cheerful] Nothing is left on your list.', vi: '[cheerful] Trong danh sách hết việc rồi.' },
  /** They ask what else there is, and the one that was left is closed as it is looked at. Nobody is told who answered it. */
  allForNow: { en: "[calm] That's all for now.", vi: '[calm] Tạm thời hết rồi.' },
  otherClosed: { en: '[calm] The other question is closed.', vi: '[calm] Câu hỏi kia đóng rồi.' },
  noMore: { en: '[calm] That was the last one.', vi: '[calm] Danh sách tới đây là hết.' },
  /** They put it off and named no time: that is an hour (`hoursSaid`). */
  later: { en: "[calm] I'll ask again in an hour.", vi: '[calm] Một tiếng nữa sẽ hỏi lại.' },
  sorry: { en: "[curious] I couldn't make that out. Once more?", vi: '[curious] Chưa nghe ra câu đó. Nói lại giúp nhé?' },
  time: { en: "[calm] Take your time, I'm here.", vi: '[calm] Cứ từ từ nghĩ nhé, không vội.' },
  stays: { en: '[cheerful] It stays on your list.', vi: '[cheerful] Sẽ giữ giúp trong danh sách.' },
  /** They let go of what they were asked. */
  leave: { en: "[calm] I won't bring that one up again.", vi: '[calm] Việc đó sẽ không nhắc nữa.' },
  needless: { en: "[curious] So you don't need that one any more?", vi: '[curious] Vậy việc đó không cần nữa, đúng không?' },
  okay: { en: '[calm] Noted.', vi: '[calm] Ghi nhận rồi.' },
  unsaid: { en: '[calm] Nothing sent.', vi: '[calm] Chưa gửi gì cả.' },
  wait: { en: '[curious] Shall I bring it up again later?', vi: '[curious] Có cần nhắc lại sau không?' },
  underway: { en: '[calm] Your message is on its way.', vi: '[calm] Lời nhắn đang trên đường tới.' },
  settled: { en: '[happy] That one has its answer.', vi: '[happy] Việc đó có câu trả lời rồi.' },
  sure: { en: "[calm] I'm here when you're ready.", vi: '[calm] Cứ thong thả nhé.' },
  busy: { en: "[calm] I won't disturb you now.", vi: '[calm] Sẽ không làm phiền lúc này.' },
  welcome: { en: '[happy] My pleasure.', vi: '[happy] Rất sẵn lòng.' },
  neither: { en: '[curious] What would you like instead?', vi: '[curious] Vậy muốn thế nào?' },
  unsent: { en: "[sorry] I didn't send that. Could you say the whole message again?", vi: '[sorry] Chưa gửi lời nhắn đó. Nói lại cả câu giúp nhé?' },
  /** To a bare yes after that: silence left them waiting (2026-12-30). Once, and it asks for all of it as that did. */
  whole: { en: "[curious] A yes won't do here. What exactly shall I pass on?", vi: '[curious] Chỉ ừ thì chưa đủ. Cần chuyển nguyên câu nào?' },
  which: { en: "[sorry] I can't find that among your agents. Which one do you mean?", vi: '[sorry] Chưa thấy cái đó trong các agent. Ý là cái nào?' },
} as const satisfies Record<string, Said>

/** Said at once when their word goes to an agent, which takes three seconds to take it: what came of it follows in the same clip. */
export const GOT: Record<'en' | 'vi', string[]> = { en: ["[cheerful] I'm passing that on.", "[cheerful] They'll have it in a second.", "[cheerful] I'll get that to them."], vi: ['[cheerful] Để chuyển lời ngay.', '[cheerful] Đang chuyển lời đây.', '[cheerful] Để báo ngay cho.'] }

/** Said when the answer takes long, the first of the same clip that it comes in. Never the same twice in a row. [told]: to an order, which may still be asked back: nothing of it
 *  says that it is being done. As it goes they hear one of GOT. */
export const MOMENTS: Record<'en' | 'vi', { asked: string[]; told: string[] }> = {
  en: { asked: ['[calm] Let me look that up.', "[calm] I'm checking that for you.", "[calm] I'll find that out."], told: ['[calm] One moment, please.', '[calm] Just a second.'] },
  vi: { asked: ['[calm] Để xem giúp cho.', '[calm] Đang tìm giúp đây.', '[calm] Đang kiểm tra giúp đây.'], told: ['[calm] Chờ chút nhé.', '[calm] Đợi một chút nhé.'] },
}
/** The ways to say goodbye: another each time. */
export const BYES: Record<'en' | 'vi', string[]> = { en: ["[cheerful] I'm here if you need me.", '[happy] Talk to you later.', "[cheerful] I'll keep an eye on your agents."], vi: ['[cheerful] Khi nào cần, Chief vẫn ở đây.', '[happy] Hẹn gặp lại nhé.', '[cheerful] Có gì mới sẽ báo giúp ngay.'] }

/** All of them, each as the devices get it: with the feeling it is said in. */
export const STANDBY: Record<'en' | 'vi', readonly string[]> = { en: all('en'), vi: all('vi') }
function all(tongue: 'en' | 'vi'): string[] {
  const { asked, told } = MOMENTS[tongue]
  return [...new Set([...[OUT, ...Object.values(AWAY), ...Object.values(SHORT)].map((one) => one[tongue]), ...GOT[tongue], ...asked, ...told, ...BYES[tongue], ...usedUpTexts(tongue), ...listenedOutTexts(tongue)])]
}
/** What is said in place of [text] where its sound was never made and cannot be now: only of the day's allowance, as the voice may be used up with it. */
export function inPlaceOf(text: string): string | undefined {
  for (const tongue of ['en', 'vi'] as const) {
    const at = usedUpTexts(tongue).indexOf(text)
    if (at >= 0) return (at % 2 ? AWAY.unsentAway : AWAY.away)[tongue]
  }
  return undefined
}
/** Of those, what a person may say as well: asked to tell somebody or to look something up, where they did not hear Chief, or have no time for
 *  it. By itself it tells of no other Chief, until one was heard there (brain/room.ts). */
export const ANYBODYS: readonly string[] = [
  "I'm passing that on.", "They'll have it in a second.", "I'll get that to them.", 'Let me look that up.', "I'll find that out.", 'One moment, please.', 'Just a second.', 'That was the last one.', 'That one has its answer.',
  "I couldn't make that out. Once more?", "I can't think right now. Ask me again in a minute.", "I can't think right now. I'll tell you once I'm back.", "I still can't think.", "Take your time, I'm here.", "I'm here when you're ready.", "I'm here if you need me.", 'Talk to you later.', "That's all for now.",
  'Để chuyển lời ngay.', 'Đang chuyển lời đây.', 'Để báo ngay cho.', 'Chờ chút nhé.', 'Đợi một chút nhé.', 'Đang tìm giúp đây.', 'Đang kiểm tra giúp đây.', 'Rất sẵn lòng.', 'Ghi nhận rồi.', 'Việc đó có câu trả lời rồi.',
  'That is not sent either.', 'Câu này cũng chưa gửi được.', 'Vẫn chưa trả lời được.',
  'Chưa nghe ra câu đó. Nói lại giúp nhé?', 'Giờ chưa trả lời được. Một phút nữa hỏi lại nhé.', 'Giờ chưa trả lời được. Có lại là báo ngay nhé.', 'Mất kết nối rồi. Có lại là báo ngay nhé.', 'Cứ từ từ nghĩ nhé, không vội.', 'Cứ thong thả nhé.', 'Hẹn gặp lại nhé.',
]
