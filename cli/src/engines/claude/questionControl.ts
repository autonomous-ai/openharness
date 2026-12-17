import { numberedQuestionControl } from '../kit/questionControl.js'

export const createQuestionControl = (wait?: (ms: number) => Promise<void>) => numberedQuestionControl(({ row }) => {
  // Numbered questions normally submit on the digit. A row Claude Code numbers nothing (the teammate setup, 2.1.351,
  // #5640) carries its place from 1, as the worker's protocols carry no row 0: it is walked to from the first row.
  if (row.walk) return [...Array(Number(row.number) - 1).fill(row.walk === 'right' ? 'Right' : 'Down'), 'Enter']
  return [row.number]
}, wait)
export const questionControl = createQuestionControl()
