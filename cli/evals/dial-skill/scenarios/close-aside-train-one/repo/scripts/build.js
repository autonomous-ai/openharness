import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { coursePage, toolsPage } from '../src/pages.js'

const top = join(import.meta.dirname, '..')
const data = (name) => JSON.parse(readFileSync(join(top, 'data', `${name}.json`), 'utf8'))

mkdirSync(join(top, 'build'), { recursive: true })
writeFileSync(join(top, 'build', 'courses.html'), coursePage(data('courses')))
writeFileSync(join(top, 'build', 'tools.html'), toolsPage(data('tools')))
console.log('Built build/courses.html and build/tools.html')
