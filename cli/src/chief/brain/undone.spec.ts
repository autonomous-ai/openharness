/** What they ordered and nobody did is asked about; what was not done because they wanted it so, or could not be, is told as it is. */
import { expect, it } from 'vitest'
import { tellsUndone, undoneIn, type Order } from './undone.js'

const order = (who: string, words: string, isAtWork = false): Order => ({ agent: who, who, words, isAtWork })
it.each([
  ['Mail has not sent the letters: you told it to wait.', order('Mail', 'Wait with the letters until Monday.')], ['Site has not opened the beta, as you decided.', order('Site', 'No, keep the beta closed')], ['Site has not opened the beta, as you decided.', order('Site', 'No.')], ['Docs did not touch the old page, as you asked.', order('Docs', 'Leave the old page as it is.')],
  ['Mail never sent the letters, as you wanted.', order('Mail', 'Do not send the letters.')], ['Site did not ship on Friday, as you said.', order('Site', 'Nothing ships on a Friday.')], ['Mail chưa gửi thư nào, theo lời anh.', order('Mail', 'Khoan gửi thư.')],
])('U1 who did as they wanted, by not doing something, is not told of as if it had not: "%s"', (line, one) => { expect([undoneIn(line, [one]), tellsUndone(line)]).toEqual([undefined, false]) })
it.each([
  ['Docs did not find the file you asked for.', order('Docs', 'Find the old price file.')], ['Shop did not get the key you asked for: the bank is closed.', order('Shop', 'Get the key from the bank.')], ['Site has not finished the page you asked for: the pictures are missing.', order('Site', 'Finish the page.')],
])('U2 and why it could not is news: "%s"', (line, one) => { expect([undoneIn(line, [one]), tellsUndone(line)]).toEqual([undefined, false]) })
it.each([
  ['Site never contacted Mia, as you had asked.', order('Site', 'Work with Mia on it.')], ['Site ignored your order to work with Mia.', order('Site', 'Work with Mia on it.')], ['The critical issue: Site never contacted Mia.', order('Site', 'Work with Mia on it.')], ['Site has not used the blue one, as you had ordered.', order('Site', 'No, use the blue one.')],
])('U3 and this is what it is for: "%s"', (line, one) => { expect(undoneIn(line, [one])).toBeDefined() })
