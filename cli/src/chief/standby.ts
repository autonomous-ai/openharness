/**
 * What Chief says most, and what it must be able to say while the voice service or the model is away. The devices make each of these
 * once, while the voice works, for the voice and the language they have, and keep the sound on this computer. The one place for them:
 * the brain says these very texts (speech.ts), and this file loads nothing.
 *
 * None of them is an answer to what Chief asks, nor settles anything: another Chief may stand in the same office, with its microphone open.
 * "Okay.", which each said as an order went, was the yes to what the next had just asked (2026-12-29). So each is what a helper says to whom
 * it helps, and a Chief is told from a person by it (brain/room.ts `withoutChiefs`, brain/otherChief.spec.ts). A word or two may be anybody's,
 * and so may some of the others (ANYBODYS): those do no harm where they are heard.
 */
type Said = Record<'en' | 'vi', string>

/** What the devices say by themselves (cable/chiefPro.ts). */
export const DEVICES = {
  /** With its voice service away: from the sound this computer keeps. */
  out: { en: "[sorry] I've lost my connection. I'll tell you when I'm back.", vi: '[sorry] Mất kết nối rồi. Có lại là báo ngay nhé.' },
  /** Its cable was gone for a moment, in a talk. */
  back: { en: '[sorry] Sorry, I dropped out for a second. Go on.', vi: '[sorry] Xin lỗi, vừa mất kết nối một chút. Nói tiếp nhé.' },
} as const satisfies Record<string, Said>

/** When there is no thinking. */
export const AWAY = {
  /** They had asked something: it is answered once the model is back, by itself. */
  away: { en: "[sorry] I can't think right now. I'll tell you once I'm back.", vi: '[sorry] Giờ chưa trả lời được. Có lại là báo ngay nhé.' },
  down: { en: "[sorry] I can't think right now. Ask me again in a minute.", vi: '[sorry] Giờ chưa trả lời được. Một phút nữa hỏi lại nhé.' },
  /** Their own model for talking failed: nothing went to ours in its place (part 9). Said once; after it, `down`. */
  theirsDown: { en: "[sorry] I can't use your Talk model. Check Chief models in Harness Device.", vi: '[sorry] Không dùng được mô hình Talk. Kiểm tra mục Chief models trong Harness Device nhé.' },
  /** An answer or an order that code alone could not carry out. */
  unsentAway: { en: "[sorry] That is not sent. [concerned] I can't think right now.", vi: '[sorry] Chưa gửi được. Giờ chưa nghĩ được gì.' },
} as const satisfies Record<string, Said>

export const SHORT = {
  nothing: { en: '[cheerful] Nothing needs you right now.', vi: '[cheerful] Hiện không có gì cần quyết.' },
  noneLeft: { en: '[cheerful] Nothing is left on your list.', vi: '[cheerful] Trong danh sách hết việc rồi.' },
  /** They ask what else there is, and the one that was left is closed as it is looked at. Nobody is told who answered it. */
  allForNow: { en: "[calm] That's all for now.", vi: '[calm] Tạm thời hết rồi.' },
  otherClosed: { en: '[calm] The other question is closed.', vi: '[calm] Câu hỏi kia đóng rồi.' },
  noMore: { en: '[calm] That was the last one.', vi: '[calm] Danh sách tới đây là hết.' },
  later: { en: "[calm] I'll remind you.", vi: '[calm] Sẽ nhắc giúp sau.' },
  sorry: { en: "[curious] I couldn't make that out. Once more?", vi: '[curious] Chưa nghe ra câu đó. Nói lại giúp nhé?' },
  time: { en: "[calm] Take your time, I'm here.", vi: '[calm] Cứ từ từ nghĩ nhé, không vội.' },
  stays: { en: '[cheerful] It stays on your list.', vi: '[cheerful] Sẽ giữ giúp trong danh sách.' },
  /** They let go of what they were asked. */
  leave: { en: "[calm] I won't bring that one up again.", vi: '[calm] Việc đó sẽ không nhắc nữa.' },
  needless: { en: "[curious] So you don't need that one any more?", vi: '[curious] Vậy việc đó không cần nữa, đúng không?' },
  okay: { en: '[calm] Noted.', vi: '[calm] Ghi nhận rồi.' },
  unsaid: { en: "[calm] I won't send anything.", vi: '[calm] Vậy không gửi gì cả.' },
  wait: { en: '[curious] Shall I bring it up again later?', vi: '[curious] Có cần nhắc lại sau không?' },
  underway: { en: '[calm] Your message is on its way.', vi: '[calm] Lời nhắn đang trên đường tới.' },
  settled: { en: '[happy] That one has its answer.', vi: '[happy] Việc đó có câu trả lời rồi.' },
  sure: { en: "[calm] I'm here when you're ready.", vi: '[calm] Cứ thong thả, xong thì chạm đèn nhé.' },
  busy: { en: "[calm] I won't disturb you now.", vi: '[calm] Sẽ không làm phiền lúc này.' },
  welcome: { en: '[happy] My pleasure.', vi: '[happy] Rất sẵn lòng.' },
  neither: { en: '[curious] What would you like instead?', vi: '[curious] Vậy muốn thế nào?' },
  unsent: { en: '[sorry] That is not sent yet. Say it once more?', vi: '[sorry] Chưa gửi được gì. Nói lại giúp nhé?' },
  /** Behind what is read back in a place with people: no word tells whose yes it is, and a touch does. */
  tap: { en: '[calm] To send it, tap once.', vi: '[calm] Muốn gửi thì chạm một lần.' },
  /** And where it can't be taken back a touch alone is not enough. */
  tapAndSay: { en: '[calm] Tap me and say yes.', vi: '[calm] Chạm vào Chief rồi nói ừ nhé.' },
  /** To a bare yes after that: silence left them waiting (2026-12-30). Once, and it asks for all of it as that did. */
  whole: { en: "[curious] I'm not sure which part you mean. What should I pass on?", vi: '[curious] Chưa rõ là đồng ý phần nào. Cần nhắn lại thế nào?' },
  which: { en: "[sorry] I can't find that among your agents. Which one do you mean?", vi: '[sorry] Chưa thấy cái đó trong các agent. Ý là cái nào?' },
} as const satisfies Record<string, Said>

/** Said at once when their word goes to an agent, which takes three seconds to take it: what came of it follows in the same clip. */
export const GOT: Record<'en' | 'vi', string[]> = { en: ["[cheerful] I'm passing that on.", "[cheerful] They'll have it in a second.", "[cheerful] I'll get that to them."], vi: ['[cheerful] Để chuyển lời ngay.', '[cheerful] Đang chuyển lời đây.', '[cheerful] Để báo ngay cho.'] }

/** Said when the answer takes long, the first of the same clip that it comes in. Never the same twice in a row. */
export const MOMENTS: Record<'en' | 'vi', { asked: string[]; told: string[] }> = {
  en: { asked: ['[calm] Let me look that up.', "[calm] I'm checking that for you.", "[calm] I'll find that out."], told: ["[calm] I'm seeing to it.", '[calm] I nearly have it for you.'] },
  vi: { asked: ['[calm] Để xem giúp cho.', '[calm] Đang tìm giúp đây.', '[calm] Đang kiểm tra giúp đây.'], told: ['[calm] Đang lo giúp đây.', '[calm] Sắp xong giúp rồi đây.'] },
}
/** The ways to say goodbye: another each time. */
export const BYES: Record<'en' | 'vi', string[]> = { en: ['[cheerful] Just tap the light when you need me.', "[happy] One tap, and I'm there.", "[cheerful] I'll keep an eye on your agents."], vi: ['[cheerful] Cần thì chạm vào đèn nhé.', '[happy] Chạm đèn một cái là có ngay.', '[cheerful] Có gì mới sẽ báo giúp ngay.'] }

/** All of them, each as the devices get it: with the feeling it is said in. */
export const STANDBY: Record<'en' | 'vi', readonly string[]> = { en: all('en'), vi: all('vi') }
function all(tongue: 'en' | 'vi'): string[] {
  const { asked, told } = MOMENTS[tongue]
  return [...new Set([...[...Object.values(DEVICES), ...Object.values(AWAY), ...Object.values(SHORT)].map((one) => one[tongue]), ...GOT[tongue], ...asked, ...told, ...BYES[tongue]])]
}
/** Of those, what a person may say as well: asked to tell somebody or to look something up, where they did not hear Chief, or have no time for
 *  it. By itself it tells of no other Chief, until one was heard there (brain/room.ts). */
export const ANYBODYS: readonly string[] = [
  "I'm passing that on.", "They'll have it in a second.", "I'll get that to them.", 'Let me look that up.', "I'll find that out.", "I'm seeing to it.", 'That was the last one.', 'That one has its answer.',
  "I won't send anything.", 'Vậy không gửi gì cả.',
  "I couldn't make that out. Once more?", "I can't think right now. Ask me again in a minute.", "I can't think right now. I'll tell you once I'm back.", 'Sorry, I dropped out for a second. Go on.', "Take your time, I'm here.", "I'm here when you're ready.",
  'Để chuyển lời ngay.', 'Đang chuyển lời đây.', 'Để báo ngay cho.', 'Đang tìm giúp đây.', 'Đang kiểm tra giúp đây.', 'Rất sẵn lòng.', 'Ghi nhận rồi.', 'Việc đó có câu trả lời rồi.',
  'Chưa nghe ra câu đó. Nói lại giúp nhé?', 'Giờ chưa trả lời được. Một phút nữa hỏi lại nhé.', 'Giờ chưa trả lời được. Có lại là báo ngay nhé.', 'Mất kết nối rồi. Có lại là báo ngay nhé.', 'Xin lỗi, vừa mất kết nối một chút. Nói tiếp nhé.', 'Cứ từ từ nghĩ nhé, không vội.',
]
