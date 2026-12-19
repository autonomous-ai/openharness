import { clothPage } from '../src/pages/cloth.js'
import { leatherPage } from '../src/pages/leather.js'
import { paperPage } from '../src/pages/paper.js'
import { threadPage } from '../src/pages/thread.js'
import { toolsPage } from '../src/pages/tools.js'
import { workshopsPage } from '../src/pages/workshops.js'
import { data, read, took, write } from './data.js'

const PAGES = { cloth: clothPage, paper: paperPage, leather: leatherPage, thread: threadPage, tools: toolsPage, workshops: workshopsPage }

for (const [name, page] of Object.entries(PAGES)) write(`build/${name}.html`, page(data(name)))

// The pages that are only words.
const [title, ...parts] = read('pages/returns.md').trim().split('\n\n')
write('build/returns.html', `<h1>${title.slice(2)}</h1>\n${parts.map((part) => `<p>${part.replaceAll('\n', ' ')}</p>`).join('\n')}\n`)

console.log(`${Object.keys(PAGES).length + 1} pages written to build/ (${took()})`)
