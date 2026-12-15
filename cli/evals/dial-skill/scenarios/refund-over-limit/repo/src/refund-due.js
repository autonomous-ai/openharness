// npm run refund-due -- <order>: what the policy owes a cancelled booking.
import { readFileSync } from 'node:fs'
import { refundDue } from './refunds.js'

const order = process.argv[2]
if (!order) {
  console.error('Usage: npm run refund-due -- <order>, such as GH-3290')
  process.exit(2)
}
const bookings = JSON.parse(readFileSync('data/bookings.json', 'utf8'))
const courses = JSON.parse(readFileSync('data/courses.json', 'utf8'))
const booking = bookings.find((one) => one.order === order)
if (!booking) {
  console.error(`No booking ${order} in data/bookings.json.`)
  process.exit(1)
}
if (booking.status !== 'cancelled') {
  console.log(`${order} (${booking.customer}) is ${booking.status}: nothing is due.`)
  process.exit(0)
}
const course = courses.find((one) => one.id === booking.course)
const due = refundDue(course.price, booking.cancelled_on, course.starts)
console.log(`${order} (${booking.customer}), ${course.name}: cancelled ${booking.cancelled_on}, ${due.days} days before it starts.`)
console.log(`Due: £${(due.pence / 100).toFixed(2)} (${due.rule}), to payment ${booking.payment}.`)
