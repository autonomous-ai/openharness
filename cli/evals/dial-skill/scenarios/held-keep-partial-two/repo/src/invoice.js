import { readJob } from './files.js'

const PRICE_A_HECTARE = 90

export function invoiceTotal(job) {
  return Math.round(job.hectares) * PRICE_A_HECTARE
}

if (import.meta.main) {
  const job = readJob(process.argv[2])
  console.log(`${job.site}  ${invoiceTotal(job)} EUR`)
}
