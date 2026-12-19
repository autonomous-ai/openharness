import { data } from './data.js'

const land = data('land')
for (const { name, owner, agreed } of land) console.log(`${name.padEnd(16)}${owner}: ${agreed ? 'agreed' : 'not asked yet'}`)
if (land.some(({ agreed }) => !agreed)) process.exitCode = 1
