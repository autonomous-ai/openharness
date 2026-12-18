import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const at = (path) => new URL(`../${path}`, import.meta.url)

/** The demo's text by key, as a translator gets it. */
export function stringsOf(demo) {
  const strings = {}
  for (const scene of demo.scenes) {
    strings[`scene.${scene.id}`] = scene.text
  }
  for (const item of demo.items) {
    strings[`item.${item.id}.name`] = item.name
  }
  return strings
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const strings = stringsOf(JSON.parse(readFileSync(at('data/demo.json'), 'utf8')))
  mkdirSync(at('build/'), { recursive: true })
  writeFileSync(at('build/demo.json'), `${JSON.stringify({ from: 'en', strings }, null, 2)}\n`)
  console.log(`Wrote build/demo.json: ${Object.keys(strings).length} strings`)
}
