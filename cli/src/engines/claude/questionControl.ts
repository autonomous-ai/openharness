import { numberedQuestionControl } from '../kit/questionControl.js'
import type { CallRecord } from '../kit/questionRecord.js'
import { compactEventFromRaw, isInterruptLine, transformLine } from './normalize.js'

/** A call ends with its result, or with the interrupt that ends its turn. Claude Code's own hidden lines tell nothing, as
 *  in live.ts. */
const tells: CallRecord = (line, call) => {
  if (!line.includes(call) && !line.includes('[Request interrupted by user')) return undefined
  try {
    const raw = JSON.parse(line), message = compactEventFromRaw(raw) ? null : transformLine(raw)
    const blocks = message?.message?.content ?? []
    if (message?.type === 'assistant') return blocks.some((block) => block.type === 'tool_use' && block.id === call) ? 'start' : undefined
    return message?.type === 'user' && (isInterruptLine(message)
      || blocks.some((block) => block.type === 'tool_result' && block.tool_use_id === call)) ? 'end' : undefined
  } catch { return undefined }
}

export const createQuestionControl = (wait?: (ms: number) => Promise<void>) => numberedQuestionControl(({ row }) => {
  // Numbered questions normally submit on the digit. Preserve the shared dialog's explicit walk hint.
  if (row.walk) return [...Array(Number(row.number)).fill(row.walk === 'right' ? 'Right' : 'Down'), 'Enter']
  return [row.number]
}, tells, wait)
export const questionControl = createQuestionControl()
