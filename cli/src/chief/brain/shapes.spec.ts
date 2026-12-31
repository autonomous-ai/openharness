/** The examples that the talk is given show how an answer goes, and hold no news. "The new price page is up. Payments come on Thursday, once the bank has answered."
 *  stood there, and was told of an agent that had written nothing of the kind (2026-12-31). */
import { expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openBrief } from './brief.js'
import { openDecisions } from './decisions.js'
import { openNotes } from './notes.js'
import { prompt } from './prompts.js'
import { openTools } from './tools.js'
import { FakeReader, folder } from './testing/fakes.js'

const talk = prompt('talk'), examples = talk.slice(talk.indexOf('# Examples'))
/** What is said to a joke, a sigh or a rule of theirs, and what only asks or says that nobody knows: none of it tells how the work stands. */
const NO_NEWS = /^$|\?$|^(?:La, la, la\.|You're sweet\.|A long one\.|Two bytes meet\.|Got it[,.] |It hasn't said why\.|Nobody has said\.)/

it('no example tells how something stands but as a place to fill', () => {
  const said = [...examples.matchAll(/<say>(?:\[\w+\] )?(.*?)<\/say>/g)].map(([, words]) => words)
  expect(said.length).toBeGreaterThan(20)
  expect(said.filter((words) => !NO_NEWS.test(words) && !words.includes('{'))).toEqual([])
})
it('and what the marks are is said before the first of them', () => {
  expect(examples.indexOf('{What stands in such marks}')).toBeGreaterThan(-1)
  expect(examples.indexOf('{What stands in such marks}')).toBeLessThan(examples.indexOf('<say>'))
})
// 18 seconds were told as "a minute ago": the clocks it has are to the minute (2026-12-31).
it('what was said in this last minute is given as just now, and nothing older is', async () => {
  const start = new Date(2026, 11, 31, 12, 0, 50).getTime(), book = new Book(folder()), reader = new FakeReader(), log = (): void => {}
  const decisions = await openDecisions({ book, reader, model: 'm', log }), brief = openBrief({ reader, decisions, notes: await openNotes({ book, log }), log, now: () => start + 18_000 })
  const picture = (at: number): string => brief.compose({ heard: 'Which one do I like?', before: '' } as never, { past: [{ t: new Date(at).toISOString(), heard: 'I like the round one.', said: 'Noted.' }], unheard: [], tongue: 'en', behind: { agents: 0, starting: false } }).text
  expect(picture(start)).toContain('You last spoke with them just now, less than a minute ago.')
  expect(picture(start - 60_000)).not.toContain('just now')
})
// Its state alone, "idle", was told as news: "Harbor says it's finished."
it('an agent that has written nothing is given as that, until it writes', async () => {
  const book = new Book(folder()), reader = new FakeReader(), log = (): void => {}, harbor = reader.add('Harbor')
  const decisions = await openDecisions({ book, reader, model: 'm', log }), brief = openBrief({ reader, decisions, notes: await openNotes({ book, log }), log, now: Date.now })
  expect(brief.line(reader.agent(harbor.id)!)).toMatch(/has written nothing yet/)
  const picture = (): string => brief.compose({ heard: "What's going on?", before: '' } as never, { past: [], unheard: [], tongue: 'en', behind: { agents: 0, starting: false } }).text
  expect(picture()).toContain('No agent has finished or failed since.')
  reader.write(harbor, 'agent', 'I am working on builds and tests.')
  expect(brief.line(reader.agent(harbor.id)!)).toMatch(/said: "I am working on builds and tests\."$/)
  expect(picture()).toContain('Harbor finished at')
  brief.close(); decisions.stop()
})
it('nor is it told as unknown where a search by its name finds nothing', async () => {
  const book = new Book(folder()), reader = new FakeReader(), log = (): void => {}
  reader.add('Harbor'); reader.write(reader.add('Docs'), 'agent', 'The guide is done.')
  const decisions = await openDecisions({ book, reader, model: 'm', log }), tools = await openTools({ reader, decisions, notes: await openNotes({ book, log }), log })
  const { url, token } = tools.access('talk')
  const search = async (words: string): Promise<string> => await (await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search', arguments: { words } } }) })).text()
  expect(await search('Harbor')).toMatch(/Harbor is one of their agents, and has written nothing yet/)
  expect(await search('lighthouse')).toMatch(/Nobody has written of: lighthouse/)
  await tools.close(); decisions.stop()
})
