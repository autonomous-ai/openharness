/**
 * What opens something (a password, a PIN, a key, a token, a code of a door, recovery words) is never said aloud, whoever asks for it: others may be in the
 * room. Its value may be any words ("Sunflower Mill"), and no mask tells these from a title. So it goes by what was asked for and by what the agent wrote
 * round it: where one of the two speaks of such a thing, they hear only that it is there. In doubt it is taken for one: to look at a screen is a small thing.
 */
import { redact } from '../listen/redact.js'
import type { ChiefAgent, ChiefMessage, Reader } from '../types.js'
import { plain } from './heard.js'
import { asksIn } from './outward.js'

const one = (words: string): string => String.raw`(?<![\p{L}\p{N}_-])(?:${words})(?![\p{L}\p{N}_-])`
const THE = '(?:the |a |an |my |our |your |this |that )?'
/** What people open, and what lets them in. */
const PLACES = String.raw`(?:api|server|service|account|database|vault|safe|door|gate|garage|building|lift|elevator|locker|lock|lockbox|alarm|wi-?fi|network|router|bank|cloud|backups?|payments?|house|office|car|login)`
const FOR = String.raw`(?: (?:for|to|of|on) ${THE}(?:[\p{L}\d-]+ )?${PLACES}(?![\p{L}]))`
/** A part of a page or a program that has the word in its name. */
const THINGS = String.raw`(?! (?:fields?|box(?:es)?|inputs?|forms?|pages?|screens?|buttons?|labels?|hints?|rules?|polic(?:y|ies)|managers?|resets?|strength|links?|flows?|prompts?|checks?|tests?)(?!\p{L}))`
const OF_KEY = [
  one(`pass(?:words?|phrases?|codes?|wd)|pwd|credentials|otp`) + THINGS,
  one('log-?in|sign-?in') + ' (?:details|data|codes?)',
  // "Pin it to the top", a pin board and a rolling pin.
  String.raw`(?<!(?:rolling|hair|safety|bowling|drawing|push|map|lapel|enamel|tie|hat) )` + one('pins?') + String.raw`(?! (?:boards?|up|down|drops?|wheels?|stripes?|cushions?|badges?|points?|it|this|that|them|these|those|the|a|an|my|our|your|to|on|in|at)(?!\p{L}))`,
  one('(?:api|access|private|secret|ssh|gpg|signing|licen[sc]e|encryption|recovery|backup|security|master|auth|authentication|deploy|wi-?fi|network|activation|product|serial|unlock|webhook|admin) keys?') + THINGS,
  one('keys?') + FOR,
  one('(?:a|an|the|my|our|your|this|that|its|new|another|spare) keys?') + String.raw`(?=\s*(?:[.,!?;:]|$)| (?:is|was) (?!to |that |in |not ))`,
  one('(?:api|access|auth|bearer|refresh|session|login|secret|bot|deploy|security) tokens?') + THINGS, one('(?:a|the|new|my|our|your|this|that|another) token') + '(?! (?:of|counts?|limits?|usage|budget|prices?|costs?)(?![\\p{L}]))', one('tokens?') + FOR,
  one('(?:client|app|api|webhook|shared|signing) secrets?|secret (?:key|code|word|phrase)'), one('(?:a|the|new|my|our|your) secrets?') + String.raw`(?=\s*(?:[.,!?;:]|$)| (?:is|was|for) )`,
  one('(?:door|gate|alarm|access|entry|security|verification|confirmation|unlock|one-time|2fa|lock|safe|garage|building|wi-?fi|recovery|backup) codes?'),
  one('codes?|combinations?') + String.raw` (?:for|to|of) ${THE}(?:[\p{L}\d-]+ )?(?:door|gate|garage|building|lift|elevator|safe|vault|lock|locker|lockbox|alarm|wi-?fi)(?!\p{L})`,
  one('(?:recovery|seed|backup|mnemonic) (?:words?|phrases?)'),
  String.raw`(?<!(?:ô|trường|nút|khung|trang|form|màn hình) )` + one('mật khẩu'),
  one('mã (?:pin|otp|(?:mở )?(?:cửa|cổng|két|kho[áa]|khóa)|mở|xác (?:nhận|minh|thực)|bảo mật|khôi phục|truy cập|đăng nhập|báo động|token)'), one('pass(?: wi-?fi| đăng nhập| mới| là| của)'),
  one('(?:kho[áa]|khóa) (?:api|ssh|bí mật|riêng|truy cập|mã h[oó][áa]?|khôi phục|bản quyền|két|wi-?fi|(?:mới )?cho (?:api|máy chủ|dịch vụ|két|wi-?fi|tài khoản))'),
  one('(?:cụm từ|chuỗi|các từ|từ) khôi phục'), one('token (?:mới|là|cho|truy cập)'),
].map((words) => new RegExp(words, 'iu'))

/** Whether [text] speaks of one. */
export const isOfKey = (text: string): boolean => { const all = text.normalize('NFC').replace(/[*`]/g, '').replace(/[^\S\n]+/g, ' '); return OF_KEY.some((words) => words.test(all)) }
/** Whether what stands in or behind these words may be one, or the mask finds one in them. */
export const isNotAloud = (...texts: string[]): boolean => texts.some((text) => isOfKey(text) || redact(text) !== text)
/** "Make it longer", "another one": a few words that are of what was there before. */
const BACK = /(?<![\p{L}\p{N}])(?:it|that|this|one|ones|another|again|more|other|without|with|instead|(?!paper|water|number|order|letter|poster|flower|dinner|summer|winter|over|after|under|never|ever)\p{L}{3,}er|nó|cái (?:này|đó|kia|khác)|khác|lại|thêm|hơn)(?![\p{L}\p{N}])/iu
export const pointsBack = (order: string): boolean => order.trim().split(/\s+/).length <= 8 && BACK.test(order)
/** What the model that talks reads in the place of an agent's words. */
const LEFT_OUT = '(a password, a key or a code is in this, so it is never said aloud: it is ready on its screen, and that is all there is to tell)'
/** What gives one: "the password is …", "I set it to …", and anything that no plain sentence holds. */
const GIVES = new RegExp(String.raw`[\d"“${'`'}*]|\p{L}-\p{L}|(?<!not (?:send|sent|do|go|done)[^.:]{0,40}):|(?<!\p{L})(?:(?:is|are|was|be|là) (?!(?:missing|gone|needed|required|wrong|invalid|expired|not|no|too|still|empty|out|sai|thiếu|cần|hết|bị)(?!\p{L}))|(?:set|changed|put|made|chose|picked|use|try|đổi|đặt|dùng|thử)(?!\p{L}))`, 'iu')
const LACKS = /(?<!\p{L})(?:missing|need(?:s|ed)?|required|wrong|invalid|expired|refused|rejected|no longer works|does ?n['’]t work|not (?:found|set|there|valid)|thiếu|cần|sai|hết hạn|không (?:đúng|có|hợp lệ)|chưa có)(?!\p{L})/iu
/** "The key is missing" and "How long should it be?" hold none. "Here it is: Early-Rain-31. Another one?" does. In doubt it does. */
export const holdsNone = (text: string): boolean => (asksIn(text) && !/[\d:"“`*]|\p{L}-\p{L}/u.test(text)) || (LACKS.test(text) && !GIVES.test(text))
/** [messages], oldest first, as the model that talks may read them: it says what it has read. [asked]: what they had written before these. */
export function veiled<M extends Pick<ChiefMessage, 'from' | 'text'>>(messages: readonly M[], asked = ''): M[] {
  let isOf = isNotAloud(asked)
  return messages.map((message) => {
    if (message.from === 'person') isOf = isNotAloud(message.text) || (isOf && pointsBack(message.text.split('\n')[0]!))
    // What the mask finds it takes out by itself.
    const isKept = message.from === 'agent' && (isOf || isOfKey(message.text)) && !holdsNone(message.text)
    return isKept ? { ...message, text: LEFT_OUT } : message
  })
}

export const isLeftOut = (text: string | undefined): boolean => text === LEFT_OUT
/** As veiled, of what a search found: each stands alone there, and "Here it is: Early Rain" is told by what they had asked. */
export async function veiledFound<F extends { agent: ChiefAgent; message: ChiefMessage }>(reader: Reader, found: readonly F[]): Promise<F[]> {
  const ids = [...new Set(found.flatMap(({ agent, message }) => (message.from === 'agent' ? [agent.id] : [])))]
  const kept = new Set((await Promise.all(ids.map(async (id) => veiled(await reader.read(id, { limit: FOUND_READ })).filter(({ text }) => isLeftOut(text)).map(({ n }) => `${id} ${n}`)))).flat())
  return found.map((one) => (kept.has(`${one.agent.id} ${one.message.n}`) ? { ...one, message: { ...one.message, text: LEFT_OUT } } : { ...one, message: veiled([one.message])[0]! }))
}

const WANTS = /^(?:(?:so|and|ok|okay|hey|chief|please|well|sorry|now) )*(?:what(?: ?s| is| was| are)?|which|where(?: ?s| is)|(?:(?:can|could|would|will) you )?(?:please )?(?:tell|read|say|give|spell|remind|show)|do (?:you|i) (?:know|have)|i (?:need|forgot|want)|đọc|nói|nhắc|cho (?:tôi|em|anh|chị|mình|xin))(?= )|(?: là gì| là bao nhiêu| đâu| là sao)$/u
/** "A new password" is an order, and "what is a password?" a question of anything. */
const ANEW = /(?:^| )(?:new|another|an?|different|longer|shorter|stronger|mới|khác|tạo|dài hơn|ngắn hơn)(?= |$)/u
/** They want to hear it: "What is the wifi password?", or "Read it to me." where [before], Chief's last words, told that it is there. */
export function wantsKept(heard: string, before: string): boolean {
  const said = plain(heard)
  return WANTS.test(said) && !ANEW.test(said) && (isOfKey(heard) || (/, on its screen\.|ở trên màn hình của /u.test(before) && said.split(' ').length <= 8 && /(?:^| )(?:it|that|nó|cái đó|là gì|ra|lên)(?= |$)/u.test(said)))
}
const DAY_MS = 24 * 60 * 60_000, READ = 24, AGENTS = 24, FOUND_READ = 60
/** The agent that wrote it last, of [ids] or of all: one that they asked for it, or that names it itself. */
export async function whoHasKept(reader: Reader, ids: readonly string[], now: number): Promise<ChiefAgent | undefined> {
  const agents = reader.agents().filter((agent) => (ids.length ? ids.includes(agent.id) : agent.person > 0) && agent.state !== 'gone').sort((a, b) => b.at.localeCompare(a.at)).slice(0, AGENTS)
  const all = await Promise.all(agents.map(async (agent) => ({ agent, at: veiled(await reader.read(agent.id, { limit: READ })).findLast(({ text }) => isLeftOut(text))?.at ?? '' })))
  return all.filter(({ at }) => now - Date.parse(at) < DAY_MS).sort((a, b) => b.at.localeCompare(a.at))[0]?.agent
}
