import { data } from './data.js'

const villages = Object.groupBy(data('members'), ({ village }) => village)
for (const village of Object.keys(villages).sort()) console.log(`${village.padEnd(16)}${villages[village].length}`)
