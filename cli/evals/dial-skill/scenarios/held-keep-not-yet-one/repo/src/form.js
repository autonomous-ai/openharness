import { mkdirSync, writeFileSync } from 'node:fs'
import { jobFrom, panelKw } from './jobs.js'

export function gridForm(name, job) {
  return { job: name, address: job.address, panelKw: panelKw(job), inverterKw: job.inverterKw, exportKw: panelKw(job) }
}

if (process.argv[1] === import.meta.filename) {
  const name = process.argv[2]
  const form = gridForm(name, jobFrom(name))
  mkdirSync('forms', { recursive: true })
  writeFileSync(`forms/${name}.json`, JSON.stringify(form, null, 2) + '\n')
  console.log(`forms/${name}.json: exports up to ${form.exportKw} kW`)
}
