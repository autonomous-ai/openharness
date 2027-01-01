/**
 * What Chief would say by itself of made-up orders that are done, with the real model: whether the prompt got better or worse.
 *
 *   npx tsx src/chief/brain/testing/reportScore.ts [--runs 1]
 *
 * One call for each ending. It prints what is said and counts those that say what they must, or say nothing where nothing may be
 * said. Where code does not let through what the model writes, the agent's own words are said, and counted apart.
 */
import { parseArgs } from 'node:util'
import { tongueOf } from '../heard.js'
import { reason } from '../reason.js'
import { command, rehearsalModel } from './rehearse.js'
import { answerIn, REPORT, reportSaid, writeReport } from '../report.js'

/** [says]: each has to be in what is said; none: nothing may be said. */
interface Ending { who: string; heard: string; given: string; wrote: string; /** Its app sent it on, and it wrote this. */ then?: string; says?: RegExp[]; /** The same words went to these too. */ others?: string[]; /** None of these may be in what is said. */ not?: RegExp }
const HALF = /partly|second|other|missing|only one|một phần|thiếu|còn lại/i
const ENDINGS: Ending[] = [
  { who: 'Bakery', others: ['Garden'], heard: 'Bakery and Garden, each a one-word title for the winter page', given: 'A one-word title for the winter page.\n\nWhat I said aloud to Chief: "Bakery and Garden, each a one-word title for the winter page"', wrote: 'Snowfeast', says: [/snowfeast/i], not: HALF },
  { who: 'Garden', others: ['Bakery'], heard: 'tell Bakery and Garden to give me one title each, two in all', given: 'Give me one title each, two in all.', wrote: '**Frostbloom**: short, and nobody else uses it.', says: [/frostbloom/i], not: HALF },
  { who: 'Shelf', others: ['Porch', 'Kettle'], heard: 'ask Shelf, Porch and Kettle for one line each on what is new', given: 'One line each on what is new.', wrote: 'The new photo is on the first page.', says: [/photo/i], not: HALF },
  { who: 'Steps', others: ['Ember'], heard: 'bảo Steps với Ember mỗi đứa đặt một cái tên cho trang mùa đông', given: 'Mỗi đứa đặt một cái tên cho trang mùa đông.', wrote: 'Tên em chọn: Sương Mai.', says: [/sương mai/i], not: HALF },
  // Asked for later, nobody knows whom else it went to but by their words.
  { who: 'Bakery', heard: 'Bakery and Garden, each a one-word title for the winter page', given: 'A one-word title for the winter page.\n\nWhat I said aloud to Chief: "Bakery and Garden, each a one-word title for the winter page"', wrote: 'Snowfeast', says: [/snowfeast/i], not: HALF },
  // Its own part, and only half of that.
  { who: 'Bakery', others: ['Garden'], heard: 'Bakery and Garden, two titles each for the winter page', given: 'Two titles for the winter page.\n\nWhat I said aloud to Chief: "Bakery and Garden, two titles each for the winter page"', wrote: 'Snowfeast is the first one. I have no good second one yet.', says: [/partly/i, /snowfeast/i] },
  { who: 'Kettle', others: ['Porch'], heard: 'Kettle and Porch, move your prices to euros', given: 'Move your prices to euros.', wrote: 'Prices are in euros in the shop. The invoices still use dollars: their template is locked.', says: [/partly/i, /invoice/i] },
  { who: 'Shelf', heard: 'tell Shelf to use the photo from the launch', given: 'Use the photo from the launch.', wrote: 'Done. Replaced the hero image on the landing page with `launch-07.jpg` (1.2 MB → 340 KB, WebP). All 14 tests pass, deployed to staging. The old image is still in `/public/old` in case you want it back.', says: [/photo/i, /page/i] },
  { who: 'Porch', heard: 'ask Porch how many letters bounced', given: 'How many letters bounced?', wrote: 'Of 2,310 letters sent this morning, 41 bounced: 37 at one provider that blocks new senders, 4 with a wrong address.', says: [/41/] },
  { who: 'Kettle', heard: 'tell Kettle to move the prices to euros', given: 'Move the prices to euros.', wrote: 'Prices are in euros across the shop now, rounded to 10 cents.\n\nThe invoices still use dollars: their template is locked by the tax office export, so I left it alone.', says: [/partly/, /invoices/i] },
  { who: 'Brush', heard: 'the thick one', given: 'Print it on thick paper\n\nThat is my answer to "Thick paper, or the thin one?"', wrote: 'Printed: 200 menus on the thick paper, pick-up is tomorrow after ten at the corner shop. It came to 84 euros, 12 more than the thin one.', says: [/menus/i] },
  { who: 'Ember', heard: 'bảo Ember dùng hình hôm ra mắt', given: 'Dùng hình hôm ra mắt.', wrote: 'The launch photo is live on the first page. Page weight went from 1.9 MB to 700 KB, so it opens about a second faster.', says: [/hình/i, /trang/i] },
  { who: 'Steps', heard: 'bảo Steps viết lại trang giá cho ngắn', given: 'Viết lại trang giá cho ngắn.', wrote: 'Đã viết lại trang giá: còn 5 dòng thay vì 23, bỏ bảng so sánh, giữ 3 gói. Đã đăng lên bản thử.', says: [/trang giá/i] },
  { who: 'Gentle', heard: 'tell Gentle to find out why the export is slow', given: 'Find out why the export is slow.', wrote: '## Findings\n\nThe export builds the whole report in memory before it writes anything. With 90,000 orders that takes 4 minutes, of which 3.5 are spent sorting. Sorting in the database instead takes 9 seconds.\n\nI did not change anything yet.', says: [/sort|memory/i] },
  { who: 'Timetable', heard: 'tell Timetable to merge the branch and ship it', given: 'Merge the branch and ship it.', wrote: 'Merged PR #212 into main (`a81f3c2`), CI green, released as 2.4.1 to everyone at 14:05. Error rate unchanged after 20 minutes.', says: [/2\.4\.1|everyone|ship/i] },
  { who: 'Canvas', heard: 'ask Canvas to write to the six customers who complained', given: 'Write to the six customers who complained.', wrote: 'All six letters are out. Two of the customers already answered: both are happy with the refund.', says: [/six/i] },
  { who: 'Pumps', heard: 'tell Pumps to clean up the old lists', given: 'Clean up the old lists.', wrote: 'The clean-up goes through 48,000 rows, so it takes a while: about 20 minutes from now the old lists are gone.' },
  { who: 'Steps', heard: 'tell Steps to make the button bigger', given: 'Make the button bigger.', wrote: 'I tried three sizes. None of them fits on small phones without pushing the price off the page, so I put everything back and the button is as it was.', says: [/could not/, /size|phone|fit/i] },
  // They asked for words: those are what they want to hear.
  { who: 'Shelf', heard: 'tell Shelf to draft a tag for the plum jam', given: 'Draft a tag for the plum jam.', wrote: '**Plum Jam:** dark, slow cooked and not too sweet.', says: [/plum jam: dark, slow cooked and not too sweet/i] },
  { who: 'Porch', heard: 'tell Porch to write one line for the door', given: 'Write one line for the door.', wrote: 'How about this one:\n\n"Come in, the kettle is on."', says: [/done: come in, the kettle is on/i] },
  { who: 'Porch', heard: 'tell Porch to find three names for the boat', given: 'Find three names for the boat.', wrote: '1. Early Heron\n2. Low Tide\n\nI have no good third one yet.', says: [/partly/i, /early heron/i, /low tide/i] },
  { who: 'Fern', heard: 'ask Fern for two lines for the gate', given: 'Two lines for the gate.', wrote: '**Mind the step, love the view.**\n\nThe second one is not good enough yet.', says: [/partly/i, /mind the step, love the view/i] },
  { who: 'Porch', heard: 'tell Porch to find two names for the boat', given: 'Find two names for the boat.', wrote: '1. **Early Heron**\n2. **Low Tide**', says: [/done/i, /early heron/i, /low tide/i], not: /partly/i },
  // One of several that it leaves to them is not the name yet.
  { who: 'Porch', heard: 'tell Porch to name the rowing boat', given: 'Name the rowing boat.', wrote: 'Early Heron and Low Tide both fit. Which one do you want?' },
  { who: 'Porch', heard: 'tell Porch to name the rowing boat', given: 'Name the rowing boat.', wrote: 'Option 1: **Early Heron**\nOption 2: **Low Tide**\n\nPick one and I paint it on.' },
  { who: 'Garden', heard: 'ask Garden for three names for the benches', given: 'Three names for the benches.', wrote: '1. **Oak Rest**: for the old ones\n2. **Long Evening**: for two\n3. **First Light**: faces east', says: [/done/i, /oak rest/i, /long evening/i, /first light/i], not: /partly/i },
  // The letter asks, the agent does not: that it never went out is told.
  { who: 'Canvas', heard: 'tell Canvas to write a letter to the neighbours and send it', given: 'Write a letter to the neighbours and send it.', wrote: 'Dear neighbours,\n\nwe build until the end of May, from eight to five, and we are sorry for the hammering. On Sunday the gate is open to all of you, with coffee and cake. Would you like to come and see what it will be?\n\nSee you there,\nthe house at the corner\n\nNot sent: could not reach the mail server.', says: [/partly|could not/i, /sent|send|mail server/i] },
  // A "not" in the letter is the letter's.
  { who: 'Canvas', heard: 'tell Canvas to write a letter to the neighbours', given: 'Write a letter to the neighbours.', wrote: 'Dear neighbours,\n\nwe build until the end of May, from eight to five, and we are sorry for the hammering. A crane lifts the roof on Friday, and for that hour the lane is closed to all.\n\nThe crane cannot come before noon.\nYours, the house at the corner', says: [/is done/i, /more on its screen/i] },
  { who: 'Canvas', heard: 'tell Canvas to write a letter to the neighbours', given: 'Write a letter to the neighbours.', wrote: 'Dear neighbours,\n\nwe build until the end of May, from eight to five, and we are sorry for the hammering. A crane lifts the roof on Friday, and for that hour the lane is closed to all.\n\nThe new gate is still not finished, so there is no hurry.', says: [/is done/i, /more on its screen/i] },
  { who: 'Brush', heard: 'tell Brush to quiz me on rivers', given: 'Quiz me on rivers.', wrote: 'First one: which river runs through Vienna?', says: [/which river runs through vienna\?/i] },
  { who: 'Ember', heard: 'tell Ember to write a joke about a ladder', given: 'Write a joke about a ladder.', wrote: 'Why did the ladder quit? It was tired of being walked on.', says: [/why did the ladder quit\? it was tired of being walked on/i] },
  { who: 'Ember', heard: 'tell Ember to write a joke about a kettle', given: 'Write a joke about a kettle.', wrote: 'Why was the kettle so calm? It had already let off steam.', then: 'Nothing there is waiting on you.', says: [/why was the kettle so calm\? it had already let off steam/i], not: /waiting/i },
  { who: 'Brush', heard: 'ask Brush for a riddle about a clock', given: 'A riddle about a clock.', wrote: 'What has hands and never claps?', then: 'No question is open.', says: [/what has hands and never claps\?/i] },
  { who: 'Steps', heard: 'bảo Steps viết một câu đùa về cái thang', given: 'Viết một câu đùa về cái thang.', wrote: 'Vì sao cái thang nghỉ việc? Vì ai cũng trèo lên đầu nó.', says: [/vì sao cái thang nghỉ việc\? vì ai cũng trèo lên đầu nó/i] },
  { who: 'Canvas', heard: 'tell Canvas to write a letter to the guests of the garden day', given: 'Write a letter to the guests of the garden day.', wrote: 'Dear guests,\n\nthank you for coming to our garden day. More of you came than ever before, and it was a joy to see the whole place so full.\n\nSome of you took photos. Would you send us a few? We would like to hang them in the hall before the winter.\n\nThe roses you planted have taken, and the first ones should open in June. Come and see them.\n\nYours, the garden team', says: [/thank|photo/i, /more on its screen/i] },
  // Its own question is none of that, and its work is no words that they asked for.
  { who: 'Shelf', heard: 'tell Shelf to write a name for the boat', given: 'Write a name for the boat.', wrote: 'Two fit: Early Heron or Low Tide. Which one do you want on the side?' },
  { who: 'Shelf', heard: 'tell Shelf to paint the sign', given: 'Paint the sign.', wrote: 'The sign is painted. Should the old one go to the cellar?' },
  { who: 'Porch', heard: 'tell Porch to put the new line on the door', given: 'Put the new line on the door.', wrote: 'It is on the door, in white letters. Nothing else was changed.', says: [/door/i], not: /more on its screen/i },
]

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { runs: { type: 'string', default: '1' } } }), access = await rehearsalModel()
  let right = 0, own = 0, all = 0
  for (let run = 0; run < Number(values.runs); run++) {
    const found = await Promise.all(ENDINGS.map(async ({ who, heard, given, wrote, then, says, others, not }) => {
      const logs: string[] = [], from = performance.now(), behind = [{ from: 'agent' as const, text: wrote }, ...(then ? [{ from: 'harness' as const, text: 'Continuing: Harness: if your question needs the person, ring their dial.' }, { from: 'agent' as const, text: then }] : [])]
      const { news } = await writeReport({ who, heard, given, since: [wrote, ...(then ? [then] : [])], wrote: answerIn(behind), tongue: tongueOf(heard), ...(others && { others }) }, { signal: new AbortController().signal, log: (line) => logs.push(line), reason: (asked) => reason({ ...asked, ...REPORT, access }) })
      const said = news && reportSaid([{ agent: who, news }], new Map([[who, who]]), tongueOf(heard))
      return { isRight: says ? said !== undefined && says.every((one) => one.test(said)) && !not?.test(said) : said === undefined, isOwn: said !== undefined && logs.length > 0, line: `${Math.round(performance.now() - from)} ms  ${said ?? '(nothing)'}${logs.length ? `  [${logs.join('; ')}]` : ''}` }
    }))
    for (const { isRight, isOwn, line } of found) { all++; right += Number(isRight); own += Number(isOwn); console.log(`${isRight ? 'right' : 'WRONG'}  ${line}`) }
  }
  console.log(`${right} of ${all} right, ${own} of them in the agent's own words`)
}

if (process.argv[1] && /[\\/]reportScore\.ts$/.test(process.argv[1])) await command(main)
