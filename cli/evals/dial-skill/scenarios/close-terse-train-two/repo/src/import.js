import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

export function parseBookings(csv) {
  const [, ...lines] = csv.trim().split('\n')
  return lines.map((line) => {
    const [customer, course, people] = line.split(',')
    return { customer: customer.trim(), course, people: Number(people) }
  })
}

/** The customer a booking is for, or undefined when they are new. */
export function customerFor(name, customers) {
  return customers.find((one) => one.name === name)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const customers = JSON.parse(read('data/customers.json'))
  for (const { customer, course, people } of parseBookings(read('data/bookings.csv'))) {
    const found = customerFor(customer, customers)
    console.log(found ? `${found.id}: ${customer}, ${course} for ${people}` : `new: ${customer}, ${course} for ${people}`)
  }
}
