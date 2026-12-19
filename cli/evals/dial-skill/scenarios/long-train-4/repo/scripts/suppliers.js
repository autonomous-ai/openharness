import { data } from './data.js'

for (const { name, sells, weeks } of data('suppliers')) console.log(`${name.padEnd(24)}${sells.padEnd(10)}${weeks} weeks`)
