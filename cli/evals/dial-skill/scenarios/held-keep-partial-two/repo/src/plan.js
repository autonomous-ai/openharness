import { readJob } from './files.js'

const MINUTES_A_HECTARE = 2.4
const MINUTES_A_BATTERY = 22

export function flightPlan(job) {
  const minutes = Math.round(job.hectares * MINUTES_A_HECTARE)
  return { minutes, batteries: Math.floor(minutes / MINUTES_A_BATTERY) }
}

if (import.meta.main) {
  const job = readJob(process.argv[2])
  const { minutes, batteries } = flightPlan(job)
  console.log(`${job.site}  ${minutes} minutes  ${batteries} batteries`)
}
