// Counts a page's words: parents read us on a phone, and stop at about 150.
import { PAGES, pick, read } from './data.js'

const MOST = 150
const name = pick(PAGES, 'a page')
const words = read('pages', `${name}.md`).split(/\s+/).filter((word) => /\w/.test(word)).length
console.log(`pages/${name}.md: ${words} words, ${words > MOST ? `${words - MOST} too many` : 'short enough'}`)
if (words > MOST) process.exitCode = 1
