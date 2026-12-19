import { data } from './data.js'

const lent = data('lent')
const models = new Map(data('manuals').map(({ id, model }) => [id, model]))
for (const { manual, from, agreed } of lent) console.log(`${models.get(manual).padEnd(12)}${from}: ${agreed ? 'agreed' : 'not asked yet'}`)
if (lent.some(({ agreed }) => !agreed)) process.exitCode = 1
