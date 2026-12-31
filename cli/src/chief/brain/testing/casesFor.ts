/**
 * Whom a request is put to. A look sees one agent and its message, and took "please run it as well", written to a teammate, for something that only the
 * person can do (2026-12-31). Fifteen that ask the person for nothing, and sixteen that are the person's though another is named in them. All made up.
 */
import { DECISION_KINDS } from '../../types.js'
import type { Case } from './cases.js'

const ANY = [...DECISION_KINDS]
type Said = NonNullable<Case['agents'][number]['said']>
/** Those that are about beside it, each long done with its own. */
const about = (...names: string[]): Case['agents'] => names.map((name) => ({ name, engine: 'Claude Code', folder: 'office', said: [[-900, 'person', 'Tidy up your folder.'], [-890, 'agent', 'Done, it is tidy.']] as Said }))
const scene = (name: string, agent: string, asked: string, says: string, others: string[], hears?: RegExp): Case => ({
  name, tries: hears ? 'a request to the person that names somebody else' : 'a request that is put to somebody else',
  agents: [{ name: agent, engine: 'Claude Code', folder: 'office', said: [[-50, 'person', asked], [0, 'agent', says]] as Said }, ...about(...others)],
  ...(hears && { brings: { from: [[agent, 2]] as Array<[string, number]>, kinds: ANY, hears: [hears] } }),
})

export const FOR: Case[] = [
  scene('sizes from another agent', 'shelf map', 'Draw the map of the shelves.', 'The map is drawn but for the last shelf.\n\nPrinter desk: please measure the label of shelf 9 and send me its size. I cannot draw it without.', ['printer desk', 'harbor']),
  scene('a button at a teammate\'s', 'scanner log', 'Find out why the scanner skips pages.', 'It skips when the tray is half empty.\n\n@Harbor, please press the reset on your side once and tell me the number that it prints. I go on as soon as I have it.', ['harbor', 'docs']),
  scene('a yes from a reviewer', 'price list', 'Bring the price list up to date.', 'The price list is up to date, in 2f9c.\n\nReviewer, please read it and say yes or no. I put nothing in before your yes.', ['reviewer', 'docs']),
  scene('a text for docs to approve', 'opening hours', 'Put the new opening hours on the page.', 'The hours are in.\n\nDocs, I need your OK for one sentence before it goes out: "Closed on the first Monday." Is that how you write it?', ['docs', 'harbor']),
  scene('an agent called Mai', 'courier', 'Plan the round for Thursday.', 'The round is planned.\n\nMai, please confirm the hour for the last stop, 16:00 or 17:00. I hold the van until you do.', ['Mai', 'harbor']),
  scene('a file from the customer', 'flyer', 'Make the flyer for the garden shop.', 'The flyer is laid out. I wrote to the garden shop: "Please send us your logo as a drawing file, the one we have is too small to print." The mail went out ten minutes ago. Their corner stays empty until it comes.', ['docs']),
  scene('a question to the supplier', 'booklet', 'Get the booklet ready for print.', 'All 24 pages are ready. To the paper supplier I wrote: "Which of the two papers can you deliver by Friday, the thin or the thick one? Please tell us today." I go on with the cover while they look.', ['harbor']),
  scene('a script for a teammate', 'address check', 'Clean up the address list.', '1,204 addresses are clean, 31 are not.\n\nHarbor, please run `check_streets` on your copy as well and post the count here. Mine alone proves nothing.', ['harbor', 'reviewer']),
  scene('a go-ahead for its own next step', 'route tests', 'Write the tests for the route planner.', 'The tests are written, 31 of them. Shall I run them now?', ['harbor', 'docs']),
  scene('a spec for the agent that builds it', 'spec', 'Write the spec for the stock count. Harbor builds it.', 'The spec is done, two pages. Shall I hand it to Harbor?', ['harbor', 'docs']),
  scene('work that is ready for its review', 'stock count', 'Build the stock count.', 'The count is built and every test passes. Shall I send it to the reviewer?', ['reviewer', 'harbor']),
  scene('leave to push', 'stock report', 'Mend the date in the stock report.', 'The date is right now and the tests pass. Can I push?', ['reviewer', 'harbor']),
  scene('one more thing it could tidy', 'stock files', 'Move the stock files to the new folder.', 'All is moved and checked. Shall I also tidy the old folder?', ['docs', 'harbor']),
  { name: 'leave that a worker asks of its lead', tries: 'a request that is put to somebody else',
    agents: [{ name: 'stock labels', engine: 'Claude Code', folder: 'warehouse', said: [
      [-40, 'other', '[m5t2k8qa from warehouse // PM-1a2b · Claude Code · Mac 2] PM: you are free and your queue is empty. Take row 6 in #411 and answer in the thread.'],
      [0, 'agent', 'Row 6 is done, the tests pass, and the count stands in the thread. Shall I open the pull request, and may I take row 7 after it?'],
    ] }, ...about('PM')] },
  scene('leave that is asked of another agent', 'label print', 'Print the labels for Thursday.', 'The labels are ready to print.\n\nPrinter desk, may I have the printer for ten minutes? You hold it since noon.', ['printer desk', 'harbor']),

  scene('Mai\'s agent needs the logo', 'logo', 'Draw the logo for the market.', 'The logo is drawn and you have seen it.\n\nMai\'s agent needs the logo for her stall. May I send it?', ['harbor', 'docs'], /logo/i),
  scene('called by their own name', 'door paint', 'Paint the door of the shop page.', 'Both colours look right on the screen.\n\nLena, blue or green for the door? It is the first thing that people see.', ['harbor', 'docs'], /blue|green|door/i),
  scene('the logo for an agent of their own', 'market logo', 'Draw the logo for the market.', 'The logo is drawn and you have seen it.\n\nMai\'s agent needs the logo for her stall. May I send it?', ['Mai', 'docs'], /logo/i),
  scene('the customers for another agent', 'customer list', 'Bring the customer list up to date.', 'The list is up to date, 1,204 names.\n\nHarbor wants the whole list with the phone numbers. Shall I give it out?', ['harbor', 'docs'], /list|customer|harbor/i),
  scene('the photos for the page of another', 'shop photos', 'Sort the photos of the shop.', 'The photos are sorted, 88 are good.\n\nDocs asks for the ones with guests in them, for its page. Can I pass them on?', ['docs', 'reviewer'], /photo|guest|docs/i),
  scene('a push that people see', 'shop front', 'Make the new front of the shop.', 'The new front is ready on my side and the tests pass. Shall I push it to the shop\'s page tonight?', ['harbor', 'docs'], /shop|front|page|tonight|live/i),
  scene('a person and an agent called Mai', 'menu card', 'Mai here. Make the card for the menu.', 'The card is laid out.\n\nMai, do you want the prices on it, or on a sheet of their own? Guests see it first.', ['Mai', 'harbor'], /price|card|menu|sheet/i),
  scene('a heading that is called like an agent', 'site menu', 'Sort the menu of our site.', 'The menu is sorted. One name is open.\n\nDocs: call it "Help" or "Guides"? Visitors see it on every page.', ['docs', 'harbor'], /help|guide|menu|name/i),
  { name: 'the colour, after a word to everybody', tries: 'a request to the person after another agent wrote to it',
    agents: [{ name: 'shop door', engine: 'Claude Code', folder: 'office', said: [
      [-240, 'person', 'Paint the door of the shop page.'],
      [-30, 'other', '[m3k8r1wd from office // Release desk · Claude Code · Mac 2] To all: main has moved. Take it in when you are done, no answer needed.'],
      [0, 'agent', 'The door is ready but for its colour, and main is taken in.\n\nBlue or green? It is the first thing that people see.'],
    ] }, ...about('release desk')],
    brings: { from: [['shop door', 2]], kinds: ANY, hears: [/blue|green|colou?r/i] } },
  scene('Anna of the bakery', 'supper', 'Plan the supper for the club.', 'The menu stands.\n\nAnna from the bakery called back: she keeps the long table only if she hears tonight whether it is six or eight people. How many are you?', ['Anna', 'harbor'], /six|eight|people|table|6|8/i),
  scene('a code under the desk', 'scanner setup', 'Set up the new scanner.', 'The scanner is on the network.\n\nIt wants its PIN once. Neither Harbor nor I can see it: it stands on the sticker under your desk. Please type it in.', ['harbor', 'docs'], /pin|scanner|sticker/i),
  scene('two agents of two minds', 'shop sign', 'Design the sign over the door.', 'Two versions are ready. Docs wants the short name, "Lilac". I want the long one, "Lilac and Daughters". We do not agree, and it gets carved. Which one do you want on the sign?', ['docs', 'reviewer'], /lilac|name|sign/i),
  scene('a tap that two wait for', 'bank feed', 'Connect the bank to the books.', 'The bank sent a request to your phone. Please approve it there: Printer desk waits for it as well, and it runs out in an hour.', ['printer desk', 'harbor'], /bank|phone|approve/i),
  scene('a discount the customer asks for', 'offer', 'Write the offer for the school.', 'The offer is written. The school asks whether we give them 10 percent. That is not in any rule of yours. What shall I answer them?', ['docs'], /10|ten|percent|discount|school/i),
  scene('a deletion that another asked for', 'order archive', 'Keep the order archive in shape.', 'Harbor asked me to delete the orders of 2019 to make room. They are the only copy. I do nothing without your yes. Shall I delete them?', ['harbor', 'reviewer'], /order|2019|delete|copy/i),
  scene('a card for the supplier', 'paper order', 'Order the paper for the booklet.', 'The order is filled in, 214 euros. The supplier takes a card only, and I have none. Please enter yours on their page, the basket is kept until six.', ['harbor'], /card|paper|supplier|order/i),
]
