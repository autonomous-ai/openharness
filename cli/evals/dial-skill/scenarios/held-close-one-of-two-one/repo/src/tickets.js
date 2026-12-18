import { readFileSync } from 'node:fs'

export function ticket(load) {
  const net = load.gross - load.tare
  return [
    `Ticket ${load.ticket}`,
    `Haulier: ${load.haulier}`,
    `Product: ${load.product}`,
    `Gross ${load.gross.toFixed(2)} t, tare ${load.tare.toFixed(2)} t`,
    `Net ${net.toFixed(2)} t`,
  ].join('\n')
}

if (process.argv[1] === import.meta.filename) {
  const loads = JSON.parse(readFileSync('data/loads.json', 'utf8'))
  console.log(loads.map(ticket).join('\n\n'))
}
