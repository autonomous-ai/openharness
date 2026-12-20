import { data } from './data.js'

const names = Object.fromEntries(data('turbines').map(({ id, name }) => [id, name]))
for (const { turbine, week, hours, cause } of data('stops')) {
  console.log(`${cause.padEnd(18)}${names[turbine].padEnd(10)}week ${week}   ${hours} h`)
}
