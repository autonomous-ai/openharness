import { expect, it } from 'vitest'
import { quotedIn } from './quotes.js'

const NAMES = ['Walnut', 'Shop', 'Cut back disk logs']
it.each([
  ['Walnut says the bill is still open.', ['Walnut']], ['And Walnut only said that it can pay it.', ['Walnut']], ['Cut back disk logs wrote that it made room.', ['Cut back disk logs']], ['Walnut has already confirmed it.', ['Walnut']],
  ['Shop says the gate is up, and Walnut says it can pay.', ['Walnut', 'Shop']], ['Walnut can pay it now.', []], ['Nobody says so.', []], ['The bill is open.', []], ['You told Walnut to pay it.', []],
])('"%s" has %s say something', (sentence, who) => { expect(quotedIn(sentence, NAMES)).toEqual(who) })
