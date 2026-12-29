/**
 * What Chief says most, and what it must be able to say while the voice service or the model is away. The devices make each of these
 * once, while the voice works, for the voice and the language they have, and keep the sound on this computer. The one place for them:
 * the brain says these very texts (speech.ts), and this file loads nothing.
 */
type Said = Record<'en' | 'vi', string>

/** When there is no thinking. */
export const AWAY = {
  /** They had asked something: it is answered once the model is back, by itself. */
  away: { en: "[sorry] I can't think right now. I'll tell you once I'm back.", vi: '[sorry] Giờ chưa trả lời được. Có lại là báo ngay nhé.' },
  down: { en: "[sorry] I can't think right now. Ask me again in a minute.", vi: '[sorry] Giờ chưa trả lời được. Một phút nữa hỏi lại nhé.' },
  /** An answer or an order that code alone could not carry out. */
  unsentAway: { en: "[sorry] That is not sent. [concerned] I can't think right now.", vi: '[sorry] Chưa gửi được. Giờ chưa nghĩ được gì.' },
} as const satisfies Record<string, Said>

export const SHORT = {
  nothing: { en: '[cheerful] Nothing needs you right now.', vi: '[cheerful] Hiện không có gì cần quyết.' },
  noneLeft: { en: '[cheerful] Nothing is left.', vi: '[cheerful] Hết việc rồi.' },
  noMore: { en: '[calm] That was all.', vi: '[calm] Hết rồi.' },
  later: { en: '[calm] Later, then.', vi: '[calm] Để sau vậy.' },
  sorry: { en: '[curious] Say that once more?', vi: '[curious] Nói lại giúp nhé?' },
  time: { en: '[calm] Sure, take your time.', vi: '[calm] Ừ, cứ nghĩ đi nhé.' },
  stays: { en: '[cheerful] Okay, it stays in the list.', vi: '[cheerful] Ừ, vẫn để trong danh sách.' },
  /** They let go of what they were asked. */
  leave: { en: "[calm] Okay, I'll leave it.", vi: '[calm] Ừ, vậy thôi nhé.' },
  needless: { en: "[curious] So that's not needed any more?", vi: '[curious] Vậy là không cần nữa, đúng không?' },
  okay: { en: '[cheerful] Okay.', vi: '[cheerful] Rồi nhé.' },
  unsaid: { en: '[calm] Okay, that is not sent.', vi: '[calm] Ừ, chưa gửi gì cả.' },
  wait: { en: '[curious] Leave it for later?', vi: '[curious] Để sau nhé?' },
  underway: { en: '[calm] It is on its way.', vi: '[calm] Đang gửi rồi.' },
  settled: { en: '[happy] That one is settled.', vi: '[happy] Việc đó xong rồi.' },
  sure: { en: '[calm] Sure.', vi: '[calm] Ừ nhé.' },
  busy: { en: '[calm] Okay, later.', vi: '[calm] Ừ, để sau nhé.' },
  welcome: { en: '[happy] Anytime.', vi: '[happy] Có gì đâu.' },
  neither: { en: '[curious] What would you like instead?', vi: '[curious] Vậy muốn thế nào?' },
  unsent: { en: '[sorry] That is not sent yet. Say it once more?', vi: '[sorry] Chưa gửi được gì. Nói lại giúp nhé?' },
  which: { en: "[sorry] I can't find that. Which one do you mean?", vi: '[sorry] Chưa tìm thấy. Ý là cái nào?' },
} as const satisfies Record<string, Said>

/** Which of these is said next: never the same twice in a row. */
export const WENT: Record<'en' | 'vi', string[]> = { en: ['Sent!', 'Done, they have it.', 'They have it now.'], vi: ['Gửi rồi nhé!', 'Xong, bên đó nhận rồi.', 'Bên đó có rồi nhé.'] }

/** Said at once when their word goes to an agent, which takes three seconds to take it: what came of it follows in the same clip. */
export const GOT: Record<'en' | 'vi', string[]> = { en: ['[cheerful] Okay.', '[cheerful] Got it.', '[cheerful] All right.'], vi: ['[cheerful] Ừ.', '[cheerful] Được.', '[cheerful] Oke.'] }

/** Said when the answer takes long, the first of the same clip that it comes in. Never the same twice in a row. */
export const MOMENTS: Record<'en' | 'vi', { asked: string[]; told: string[] }> = {
  en: { asked: ['[calm] Let me look.', '[calm] One moment.', '[calm] Let me see.', '[calm] Just a second.'], told: ['[calm] One moment.', '[calm] Just a second.'] },
  vi: { asked: ['[calm] Để xem đã.', '[calm] Chờ chút nhé.', '[calm] Để xem nào.'], told: ['[calm] Chờ chút nhé.', '[calm] Chờ tí nhé.'] },
}
/** The ways to say goodbye: another each time. */
export const BYES: Record<'en' | 'vi', string[]> = { en: ['[cheerful] Bye!', '[happy] Talk soon.', '[cheerful] Okay, bye!'], vi: ['[cheerful] Chào nhé!', '[happy] Hẹn gặp sau.', '[cheerful] Ừ, chào nhé!'] }

/** All of them, each as the devices get it: with the feeling it is said in. */
export const STANDBY: Record<'en' | 'vi', readonly string[]> = { en: all('en'), vi: all('vi') }
function all(tongue: 'en' | 'vi'): string[] {
  const { asked, told } = MOMENTS[tongue]
  return [...new Set([...[...Object.values(AWAY), ...Object.values(SHORT)].map((one) => one[tongue]), ...WENT[tongue].map((one) => `[cheerful] ${one}`), ...GOT[tongue], ...asked, ...told, ...BYES[tongue]])]
}
