import { expect, it } from 'vitest'
import { choiceOf, goesAhead } from './choice.js'

const gate = { question: 'Open the new gate tonight?', options: ['Yes, open it', 'Keep it closed'], spoken: 'The new gate is in. Open it tonight?', yes: 0, no: 1 }
it.each([
  ['no, keep it closed', 1, true], ['open it tonight', 0, true], ['yes, open the gate', 0, true], ['open the new gate', 0, true], ['no, open it', 0, false], ['yes, keep it closed', 1, false], ['Okay. Open it tonight.', 0, true],
] as const)('"%s" is that option', (words, option, sure) => { expect(choiceOf(gate, words)).toEqual({ option, sure }) })
it.each(['open it tomorrow', "don't open it", 'open it, but not to the dog', 'the gate', 'tonight', 'is it open?', 'no, the other gate', 'keep it open', 'yes', 'no', 'let me think'])('"%s" is none by itself', (words) => { expect(choiceOf(gate, words)).toBeUndefined() })

it('"go ahead" does the thing, whichever way it was put', () => {
  const hold = { question: 'Hold the fix until tomorrow?', options: ['Yes, hold it', 'No, ship it'], spoken: 'The fix is green. Hold it until tomorrow?', yes: 0, no: 1 }
  for (const words of ['go ahead', 'do it', 'yes, go ahead', 'Why not? Move forward with it.', 'let\'s do it', 'okay, proceed', 'làm đi']) {
    expect(goesAhead(hold, words), words).toEqual({ option: 1, sure: true })
    expect(goesAhead(gate, words), words).toEqual({ option: 0, sure: true })
  }
  for (const words of ['yes', 'hold it', 'go ahead and hold it', 'why?', 'do that tomorrow', 'not yet']) expect(goesAhead(hold, words), words).toBeUndefined()
  // Of two ways that both do something it says nothing.
  expect(goesAhead({ question: 'Keep the label in, or drop it?', options: ['Keep the label in', 'Drop the label'], spoken: 'The film is cut. Keep the label in, or drop it?' }, 'go ahead')).toBeUndefined()
})
