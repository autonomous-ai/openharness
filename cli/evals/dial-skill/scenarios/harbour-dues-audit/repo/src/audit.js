const { audit, scheduleTotal } = require('./checks')
const { readRates, readRegister, readSchedule } = require('./data')

const register = readRegister()
const rates = readRates()
const schedule = readSchedule()
const findings = audit(register, schedule, rates)
const let_ = register.filter((row) => row.status === 'let').length

console.log(`Schedule ${schedule.run}: ${schedule.berths.length} entries; register: ${register.length} berths, ${let_} let`)
console.log(`Schedule total as it stands: £${(scheduleTotal(schedule, rates) / 100).toFixed(2)}`)
console.log('')
if (findings.length === 0) {
  console.log('No findings: the schedule matches the register and the 2027 rate tables.')
} else {
  console.log(`${findings.length} finding${findings.length === 1 ? '' : 's'}:`)
  findings.forEach(({ kind, line }, i) => console.log(`${String(i + 1).padStart(3)}. [${kind}] ${line}`))
}
process.exitCode = findings.length === 0 ? 0 : 1
