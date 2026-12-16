// Checks a zone file before it is loaded at Recordcrook: each line a record of a type Recordcrook takes, every name a
// target ending in a dot, and no name with a CNAME beside any other record, which resolvers refuse.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const TYPES = ['MX', 'TXT', 'ALIAS', 'CNAME', 'A', 'AAAA', 'CAA', 'SRV']

export function parse(text) {
  return text.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('$') && !line.startsWith(';'))
    .map((line) => {
      const [host, type, ...value] = line.split(/\s+/)
      return { host, type, value: value.join(' ') }
    })
}

export function problems(records) {
  const found = []
  for (const { host, type, value } of records) {
    if (!TYPES.includes(type)) found.push(`${host}: ${type} is no record type Recordcrook takes`)
    const target = type === 'MX' ? value.split(' ')[1] : value
    if (['MX', 'ALIAS', 'CNAME'].includes(type) && !target?.endsWith('.')) found.push(`${host} ${type}: ${target} must end with a dot`)
    if (type === 'TXT' && !/^".*"$/.test(value)) found.push(`${host} TXT: the value must be quoted`)
  }
  for (const { host } of records.filter((record) => record.type === 'CNAME')) {
    if (records.filter((record) => record.host === host).length > 1) found.push(`${host}: a CNAME stands alone`)
  }
  return found
}

function main(file) {
  const records = parse(readFileSync(file, 'utf8'))
  const found = problems(records)
  if (found.length > 0) {
    console.error(`${file}: ${found.length} problems\n${found.map((one) => `  - ${one}`).join('\n')}`)
    process.exitCode = 1
    return
  }
  console.log(`${file}: ${records.length} records, no problems`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv[2])
