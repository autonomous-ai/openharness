import { readFileSync } from 'node:fs'

/** The units with something owed, the most first. */
export function arrears(units) {
  return units.filter(({ monthsOwed, partPaid }) => monthsOwed > 0 && partPaid === 0)
    .map(({ unit, tenant, rent, monthsOwed }) => ({ unit, tenant, owed: rent * monthsOwed }))
    .sort((a, b) => b.owed - a.owed)
}

if (process.argv[1] === import.meta.filename) {
  const units = JSON.parse(readFileSync('data/units.json', 'utf8'))
  for (const { unit, tenant, owed } of arrears(units)) console.log(`Unit ${unit}  ${tenant}  £${owed}`)
}
