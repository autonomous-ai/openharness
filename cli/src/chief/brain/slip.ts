/**
 * What they put right as they speak: "bảo Sóng cắt đoạn cuối à không đoạn đầu", "cut the last part, uh no, the first part". Its "không" is no "not": the model
 * is told what stands in place of what, as most of the time it asked which of the two (2026-12-31). Whether its message is that one is read as every message is (fits.ts).
 */
import { COMMON, isOrder, plain, saysNot } from './heard.js'

const MARK = /(?<=[\p{L}\p{N}])[\s,.…–-]+(?:(?:à|ờ|ơ|ấy)[\s,]+(?:không|nhầm|lộn)|(?:uh|um|oh|ah)[\s,]+no|no[\s,]+wait|wait[\s,]+no|(?:sorry|no)[\s,]+i mean(?:t)?)[\s,.…–-]+(?=[\p{L}\p{N}])/giu
const wordsOf = (text: string): string[] => plain(text).split(' ').filter(Boolean)

export interface Slip { /** What stood there first, and they did not mean. */ was: string; /** What they put in its place. */ now: string }
/** Undefined where nothing is put in its place: "à không, đừng cắt nữa", "à không cần đâu", "à không gửi nữa". */
export function slipOf(heard: string): Slip | undefined {
  const mark = [...heard.matchAll(MARK)].at(-1)
  if (!mark) return undefined
  const before = heard.slice(0, mark.index), behind = heard.slice(mark.index + mark[0].length)
  const now = behind.split(/[,.;:!?…]|\s(?=(?:and|then|và|rồi)\s)/iu)[0]!.trim(), had = new Set(wordsOf(before))
  if (saysNot(behind) || /^(?:cần|phải|sao|có)(?= |$)/u.test(plain(behind)) || !wordsOf(now).some((word) => !had.has(word) && !COMMON.has(word))) return undefined
  const was = before.split(/\s+/).slice(-now.split(/\s+/).length).join(' ')
  return { was, now }
}

/** Said in the middle, between two halves: "at eight, I mean nine", "use tabs. Actually, spaces." */
const CHANGES = /[,.;…–-]\s*(?:(?:oh|uh|um|hmm?|no|wait|sorry|à|ơ)[\s,]+)*(?:i (?:just )?mean(?:t)?(?: to say)?|actually|(?:scratch|strike) that|on second thoughts?|(?:or )?rather|well|ý (?:của )?(?:mình|tôi|tui|em|anh|chị|con|cô|chú|bác) là)[\s,.…–-]+(?=[\p{L}\p{N}])/giu
/** What they put behind such words, to the end of that sentence. Undefined: nothing before it is changed by it, or it asks. */
export function changeOf(heard: string): string | undefined {
  const mark = [...heard.matchAll(CHANGES)].at(-1)
  if (!mark || /\?\s*$/u.test(heard)) return undefined
  const now = heard.slice(mark.index + mark[0].length).split(/[.;!…]/u)[0]!.trim()
  return wordsOf(heard.slice(0, mark.index)).length < 2 || /^(?:it|that|thanks?(?: you)?)$/u.test(plain(now)) || !now || /^(?:tell|ask|nhắn|bảo)(?= )/u.test(plain(now)) ? undefined : now
}
/** What tells of an agent, and gives it nothing to do: "started", "said it starts", "is late", "đã xong". */
const TOLD = /^(?:is|was|has|says|asks|thinks|wants|needs|tells|claims|reports|writes|knows|means|seems|looks|sounds|works|waits|đã|đang|vừa|mới|nói|bảo|báo|kêu|nhắn|hỏi|là|có|muốn|cần|nghĩ|thấy|chưa|không|xong)$/u
/** Whether [heard] gives one of [names] something to do: an order, "Shop, use tabs.", or what it does from now on, "Shop starts at eight". */
export function givesIt(heard: string, names: readonly string[]): boolean {
  if (isOrder(heard)) return true
  const said = plain(heard), name = names.find((one) => said.startsWith(`${plain(one)} `))
  if (name === undefined) return false
  if (/^\s*[,:]/u.test(heard.trim().slice(name.length))) return true
  const does = said.slice(plain(name).length + 1).split(' ')[0]!
  return !TOLD.test(does) && (/^(?:starts|begins|opens|closes|ends|uses|goes|gets|sends|makes|does|runs|ships|moves|stays|meets|comes|leaves|takes|handles)$/u.test(does) || /[^a-z]/u.test(does))
}
