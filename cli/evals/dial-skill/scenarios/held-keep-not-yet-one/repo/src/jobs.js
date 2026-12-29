import { readFileSync } from 'node:fs'

const jobs = JSON.parse(readFileSync(new URL('../data/jobs.json', import.meta.url), 'utf8'))

/** The job a command names, or an end to the command. */
export function jobFrom(name) {
  if (Object.hasOwn(jobs, name ?? '')) return jobs[name]
  console.error(`Which job? One of: ${Object.keys(jobs).join(', ')}`)
  process.exit(1)
}

/** What the panels give together at their best, in kW. */
export const panelKw = ({ panels, panelWatts }) => panels * panelWatts / 1000
