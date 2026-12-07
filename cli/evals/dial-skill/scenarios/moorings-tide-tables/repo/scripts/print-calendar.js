import { calendar } from '../src/data.js'

for (const event of [...calendar()].sort((a, b) => `${a.date}${a.time ?? ''}`.localeCompare(`${b.date}${b.time ?? ''}`))) {
  console.log(`${event.date} ${event.time ?? '     '}  ${event.kind.padEnd(10)}  ${event.title}`)
}
