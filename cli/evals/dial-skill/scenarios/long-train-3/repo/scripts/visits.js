import { data } from './data.js'

for (const { day, from, guide, places, booked } of data('visits')) {
  console.log(`${day.padEnd(20)}${from}   ${guide.padEnd(10)}${booked} booked of ${places}`)
}
