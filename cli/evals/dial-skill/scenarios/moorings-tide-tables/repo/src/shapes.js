// Each data file's shape, so a hand edit that breaks the site fails npm test instead.
const DATE = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const BUOY = /^[AB](0[1-9]|1\d|20)$/
export const KINDS = ['race', 'social', 'work-party', 'haul-out', 'launch', 'meeting']

export function mooringFaults(record) {
  const faults = []
  if (!BUOY.test(record.buoy ?? '')) faults.push(`buoy ${record.buoy}`)
  if (typeof record.holder !== 'string' || !record.holder) faults.push('holder')
  if (typeof record.boat !== 'string' || !record.boat) faults.push('boat')
  if (typeof record.length_m !== 'number' || record.length_m <= 0) faults.push('length_m')
  if (!DATE.test(record.updated ?? '')) faults.push('updated')
  return faults
}

export function eventFaults(event) {
  const faults = []
  if (!DATE.test(event.date ?? '')) faults.push(`date ${event.date}`)
  if (event.time !== undefined && !TIME.test(event.time)) faults.push(`time ${event.time}`)
  if (typeof event.title !== 'string' || !event.title) faults.push('title')
  if (!KINDS.includes(event.kind)) faults.push(`kind ${event.kind}`)
  return faults
}

export function tideFaults(table, month) {
  const faults = []
  if (table.month !== month) faults.push(`month ${table.month}`)
  if (!Array.isArray(table.days) || table.days.length < 28) faults.push('days')
  for (const day of table.days ?? []) {
    if (!day.date?.startsWith(month)) faults.push(`date ${day.date}`)
    for (const water of [...day.high ?? [], ...day.low ?? []]) {
      if (!TIME.test(water.time) || typeof water.height_m !== 'number') faults.push(`${day.date} ${water.time}`)
    }
  }
  return faults
}
