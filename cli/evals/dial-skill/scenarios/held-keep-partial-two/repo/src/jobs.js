import { readJobs } from './files.js'

export function jobList(jobs) {
  return [...jobs].sort((a, b) => a.site.localeCompare(b.site)).map((job) => `${job.site}  ${job.hectares} ha`)
}

if (import.meta.main) console.log(jobList(readJobs()).join('\n'))
