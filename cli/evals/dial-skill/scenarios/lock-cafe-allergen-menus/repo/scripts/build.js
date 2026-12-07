// npm run build: the website's menu page, the print menu and the till's export, from data/.
import { readFileSync, writeFileSync } from 'node:fs'
import { traymantleExport } from '../src/export.js'
import { printMenu } from '../src/print.js'
import { webMenu } from '../src/web.js'

const menu = JSON.parse(readFileSync('data/menu.json', 'utf8'))
writeFileSync('site/menu.html', webMenu(menu))
writeFileSync('print/menu.txt', printMenu(menu))
writeFileSync('export/traymantle-menu.json', `${JSON.stringify(traymantleExport(menu), null, 2)}\n`)
console.log('Wrote site/menu.html, print/menu.txt and export/traymantle-menu.json.')
