import { readLoan } from './loans.js'

export function crateList({ crates }) {
  return crates.map((crate) => `crate ${crate.no}  ${Math.round(crate.kg * 2.205)} kg  ${crate.holds}`).join('\n')
}

if (import.meta.main) console.log(crateList(readLoan(process.argv[2])))
