import { weatherLine } from '../src/weather.js'
import { data } from './data.js'

for (const one of data('forecast')) console.log(weatherLine(one))
