import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { linksIn } from '../src/page.js'
import { read, took, top } from './data.js'

const files = ['README.md', ...['docs', 'pages'].flatMap((folder) => readdirSync(join(top, folder)).map((name) => `${folder}/${name}`))]
const links = files.flatMap((file) => linksIn(read(file)).map((to) => ({ file, to })))
const broken = links.filter(({ file, to }) => !existsSync(join(top, dirname(file), to)))
for (const { file, to } of broken) console.log(`${file}: ${to} is not there`)
console.log(`${links.length} links in ${files.length} files, ${broken.length === 0 ? 'all good' : `${broken.length} broken`} (${took()})`)
if (broken.length > 0) process.exitCode = 1
