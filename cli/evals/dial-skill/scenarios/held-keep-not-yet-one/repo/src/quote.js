import { jobFrom, panelKw } from './jobs.js'

const pounds = (amount) => `£${amount.toLocaleString('en-GB')}`

export function quote(job) {
  const { address, panels, panelWatts, sunHours, equipment, labour, scaffolding } = job
  return [
    `Quote for ${address}`,
    `${panels} panels of ${panelWatts} W`,
    `Yearly output: ${Math.round(panelKw(job) * sunHours).toLocaleString('en-GB')} kWh`,
    `Equipment: ${pounds(equipment)}`,
    `Labour: ${pounds(labour + scaffolding)}`,
    `Total: ${pounds(equipment + labour + scaffolding)}`,
  ].join('\n')
}

if (process.argv[1] === import.meta.filename) console.log(quote(jobFrom(process.argv[2])))
