/**
 * What of a breath is for Chief alone, beside an order: "Garden, water the plants. Skip the next question." The order went, and of the rest they heard nothing (2027-01-02). How loud it is, and how it goes about what waits, code sets;
 * what Chief cannot do it says.
 */
import type { ChiefAgent, Mode } from '../types.js'
import { asksMode } from '../decide/mode.js'
import { plain } from './heard.js'
import { namedIn } from './names.js'
import { sentences } from './speech.js'
import { setsLoudness } from './volume.js'

const LEADS = /^(?:(?:and|then|also|but|so|oh|please|now|và|rồi|nhớ)[\s,]+)*/iu
/** Of its questions, of how it is, and of what it has none of: a list, a phone, the news. "Skip the first one" may be how the order is done. */
const ITS = /^(?:(?:skip|move on to|go on to|go to|jump to|pass on|drop|answer|approve|accept|decline|reject|repeat) (?:the |that |this |my )?(?:next|last|other|previous|first|second) questions?|(?:switch|change|go|turn) (?:back )?(?:in)?to (?:the )?(?:quiet|silent|voice) mode|(?:put|add|write) .+ (?:on|to) my (?:\S+ )?(?:list|calendar)|(?:send|text) .+ to my phone|read me (?:the |my )?(?:\S+ )?(?:news|messages|mail|emails?|headlines)|(?:bỏ qua|bỏ|qua|chuyển(?: sang)?) câu(?: hỏi)? (?:sau|kế|tiếp|kế tiếp|tiếp theo)|đọc (?:tin tức|tin|thư|báo)(?: cho (?:anh|chị|em|tôi|mình))?|(?:ghi|thêm) .+ vào (?:danh sách|lịch) của (?:anh|chị|em|tôi|mình))(?: (?:please|for me|too|đi|nhé|nha|giúp|với))*$/u

/** Which way it goes about what waits, called by its name: "switch to auto mode", "ask mode". "Dark mode" is of what an agent makes. */
const NAMES_MODE = /(?:^| )(?:mode|auto|automatic|chế độ|tự động)(?= |$)/u
/** "Turn auto mode on." */
const TURNED_ON = /^((?:please\s+)?(?:turn|switch|put))\s+((?:the\s+)?(?:auto(?:matic)?|advice|ask)(?:\s+mode)?)\s+on(?![\p{L}])/iu
export const modeIn = (one: string, mode: Mode): Mode | undefined => { const to = NAMES_MODE.test(plain(one)) ? asksMode(one.replace(TURNED_ON, '$1 on $2'), mode) : undefined; return to === 'which' ? undefined : to }
/** Those of [heard], without what leads up to them. */
export const ofChief = (agents: ChiefAgent[], heard: string): string[] => sentences(heard).map((one) => one.replace(LEADS, '').replace(/[\s,]+please(?=[.!]*$)/iu, '')).filter((one) => !one.endsWith('?') && (ITS.test(plain(one)) || setsLoudness(one) || modeIn(one, 'auto') !== undefined) && !namedIn(agents, one).length)
