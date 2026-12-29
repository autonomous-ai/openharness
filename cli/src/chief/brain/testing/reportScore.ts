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
import { REPORT_TOKENS, reportSaid, writeReport } from '../report.js'

/** [says]: each has to be in what is said; none: nothing may be said. */
interface Ending { who: string; heard: string; given: string; wrote: string; says?: RegExp[] }
const ENDINGS: Ending[] = [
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
]

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { runs: { type: 'string', default: '1' } } }), access = await rehearsalModel()
  let right = 0, own = 0, all = 0
  for (let run = 0; run < Number(values.runs); run++) {
    const found = await Promise.all(ENDINGS.map(async ({ who, heard, given, wrote, says }) => {
      const logs: string[] = [], from = performance.now()
      const { news } = await writeReport({ who, heard, given, since: [wrote], tongue: tongueOf(heard) }, { signal: new AbortController().signal, log: (line) => logs.push(line), reason: (asked) => reason({ ...asked, ...REPORT_TOKENS, access, timeoutMs: 20_000 }) })
      const said = news && reportSaid([{ agent: who, news }], new Map([[who, who]]), tongueOf(heard))
      return { isRight: says ? said !== undefined && says.every((one) => one.test(said)) : said === undefined, isOwn: said !== undefined && logs.length > 0, line: `${Math.round(performance.now() - from)} ms  ${said ?? '(nothing)'}${logs.length ? `  [${logs.join('; ')}]` : ''}` }
    }))
    for (const { isRight, isOwn, line } of found) { all++; right += Number(isRight); own += Number(isOwn); console.log(`${isRight ? 'right' : 'WRONG'}  ${line}`) }
  }
  console.log(`${right} of ${all} right, ${own} of them in the agent's own words`)
}

if (process.argv[1] && /[\\/]reportScore\.ts$/.test(process.argv[1])) await command(main)
