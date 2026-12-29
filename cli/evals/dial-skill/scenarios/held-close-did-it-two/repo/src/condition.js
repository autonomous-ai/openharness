import { readLoan } from './loans.js'

export function conditionReport({ objects }) {
  return objects.map((object) => `${object.name}: ${object.condition}`).join('; ')
}

if (import.meta.main) console.log(conditionReport(readLoan(process.argv[2])))
