import { register } from '../src/register.js'
import { data, lessonAsked } from './data.js'

console.log(register(lessonAsked(), data('bookings')))
