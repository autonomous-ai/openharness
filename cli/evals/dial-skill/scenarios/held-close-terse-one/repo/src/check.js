import { readFileSync } from 'node:fs'
import { checkDigit } from './barcode.js'

const read = (name) => JSON.parse(readFileSync(`data/${name}.json`, 'utf8'))

/** What is wrong with a box, a line each. */
export function checkBox(box) {
  const problems = []
  if (!/^\d{13}$/.test(box.barcode)) problems.push('box: the barcode is not 13 digits')
  else if (Number(box.barcode[12]) !== checkDigit(box.barcode)) problems.push(`box: the barcode's last digit should be ${checkDigit(box.barcode)}`)
  return problems
}

if (process.argv[1] === import.meta.filename) {
  const problems = checkBox(read('box'))
  console.log(problems.length === 0 ? 'All good.' : problems.join('\n'))
  process.exitCode = problems.length === 0 ? 0 : 1
}
