import { readRunners } from './runners.js'

export function startList(runners) {
  return runners.filter((runner) => runner.club).sort((a, b) => a.bib - b.bib)
    .map((runner) => `${runner.bib}  ${runner.name}  ${runner.category}  ${runner.club}`.trim())
}

if (import.meta.main) console.log(startList(readRunners()).join('\n'))
