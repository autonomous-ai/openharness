import { data } from './data.js'

for (const { code, name, stock, reorder, full } of data('tools')) {
  console.log(`${code}   ${name.padEnd(30)}${String(stock).padStart(3)} in stock, reorder at ${reorder}, full at ${full}`)
}
