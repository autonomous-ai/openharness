/**
 * What they put right as they speak: "bảo Sóng cắt đoạn cuối à không đoạn đầu", "cut the last part, uh no, the first part". Its "không" is no "not": the model
 * is told what stands in place of what, as most of the time it asked which of the two (2026-12-31). Whether its message is that one is read as every message is (fits.ts).
 */
import { COMMON, plain, saysNot } from './heard.js'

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
