import { readLot } from './lots.js'

export function orderSheet(lot) {
  const sheet = { yarn: lot.yarn, kg: lot.kg, cones: lot.cones, metres: lot.metresPerCone }
  return `lot ${lot.lot}  ${sheet.yarn}\n${sheet.kg} kg on ${sheet.cones} cones\n${sheet.metres} m`
}

if (import.meta.main) console.log(orderSheet(readLot(process.argv[2])))
