import { readFileSync } from 'node:fs'

const kg = (weight) => `${weight.toFixed(1)} kg`
const sum = (numbers) => numbers.reduce((total, each) => total + each, 0)

export function packingList(number, { to, crates }) {
  const net = sum(crates.map(({ wheels, wheelKg, crateKg }) => wheels * wheelKg + crateKg))
  const gross = sum(crates.map(({ wheels, wheelKg, crateKg }) => wheels * wheelKg + crateKg))
  return [
    `Shipment ${number} to ${to}`,
    ...crates.map(({ cheese, wheels, wheelKg }, i) => `${i + 1}. ${cheese}, ${wheels} wheels of ${kg(wheelKg)}`),
    `Net ${kg(net)}`,
    `Gross ${kg(gross)}`,
  ].join('\n')
}

if (process.argv[1] === import.meta.filename) {
  const number = process.argv[2]
  const shipment = JSON.parse(readFileSync('data/shipments.json', 'utf8'))[number]
  if (!shipment) {
    console.error('Which shipment? npm run packing -- <shipment>')
    process.exit(1)
  }
  console.log(packingList(number, shipment))
}
