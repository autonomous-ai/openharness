import { bySize } from '../src/sizes.js'
import { data } from './data.js'

for (const { size, bikes } of bySize(data('bikes'))) console.log(`${String(size).padStart(3)} cm  bikes ${bikes.join(', ')}`)
