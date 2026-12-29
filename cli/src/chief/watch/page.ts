/** The page's own files, in `page/`: plain HTML, CSS and JavaScript, served as they are. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

declare const __CHIEF_WATCH_PAGE__: string

export const PAGE_FILES = { 'index.html': 'text/html; charset=utf-8', 'page.css': 'text/css; charset=utf-8', 'page.js': 'text/javascript; charset=utf-8' } as const
/** Which page this is: a tab left open from before an update loads the new one. */
export const pageBuild = (): string => createHash('sha256').update((Object.keys(PAGE_FILES) as PageFile[]).map(pageFile).join('')).digest('hex').slice(0, 12)
export type PageFile = keyof typeof PAGE_FILES

// The release bundle carries them inside cli.js (build-bundle.mjs `define`); a dev checkout and the tests read the files,
// from src/ or from dist/, which has none of its own.
export function pageFile(name: PageFile): string {
  return typeof __CHIEF_WATCH_PAGE__ === 'string' ? (JSON.parse(__CHIEF_WATCH_PAGE__) as Record<PageFile, string>)[name]
    : readFileSync(new URL(`../../../src/chief/watch/page/${name}`, import.meta.url), 'utf8')
}
