import { readLot } from './lots.js'

const NAME_MAX = 12

export function coneLabel(lot) {
  return `${lot.yarn.slice(0, NAME_MAX)} · lot ${lot.lot}`
}

if (import.meta.main) console.log(coneLabel(readLot(process.argv[2])))
