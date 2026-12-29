import { readFileSync } from 'node:fs'

const HOURS = 'Monday to Friday 8am to 6pm'

export function boosterLetter({ pet, practice }) {
  return [
    'Dear Owner,',
    '',
    `${pet} is due a booster. Please book a visit at ${practice}, at the desk or on ternhallow.io.`,
    '',
    `We are open ${HOURS}.`,
    '',
    'Ternhallow Vets',
  ].join('\n')
}

if (process.argv[1] === import.meta.filename) {
  const boosters = JSON.parse(readFileSync('data/boosters.json', 'utf8'))
  console.log(boosters.map(boosterLetter).join('\n\n---\n\n'))
}
