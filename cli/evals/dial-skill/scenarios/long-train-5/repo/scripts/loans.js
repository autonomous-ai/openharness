import { data } from './data.js'

for (const { recorder, who } of data('loans')) console.log(`${recorder.padEnd(14)}${who}`)
