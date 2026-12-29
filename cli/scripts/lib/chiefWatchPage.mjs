import { readFileSync } from 'node:fs'

const FOLDER = new URL('../../src/chief/watch/page/', import.meta.url)

/** The page of `harness chief watch` by file, as JSON: the installed CLI is cli.js alone (src/chief/watch/page.ts reads it). */
export const readChiefWatchPage = () => JSON.stringify(Object.fromEntries(['index.html', 'page.css', 'page.js']
  .map((file) => [file, readFileSync(new URL(file, FOLDER), 'utf8')])))
