import { confirmation } from '../src/confirm.js'
import { data, pick } from './data.js'

const bookings = data('bookings')
const id = pick(bookings.map((booking) => booking.id), 'a booking')
const booking = bookings.find((one) => one.id === id)
console.log(confirmation(booking, data('lessons').find((lesson) => lesson.id === booking.lesson)))
