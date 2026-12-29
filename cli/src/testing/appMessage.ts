/** A message as an app sends it, with its own id (#6057): what the app hears of it (core/input.ts), and what it is counted as. */
import { outcomeReceipt } from '../core/input.js'
import type { MessageOutcome } from '../lib/sessionInput.js'

export function appMessage(id = 'b7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a45') {
  const told: string[][] = [], counted: MessageOutcome[] = []
  const receipt = outcomeReceipt((state, words) => { told.push(words === undefined ? [state] : [state, words]) }, id, (outcome) => { counted.push(outcome) })!
  return { told, counted, receipt }
}
