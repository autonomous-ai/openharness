import { csvRow } from './csv.js'

export const COLUMNS = ['email', 'name', 'subscribed_at']

export function parseArgs(argv) {
  const options = { list: null }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--list') {
      options.list = argv[++i]
      if (!options.list) throw new Error('--list needs a list id')
    } else {
      throw new Error(`unknown option ${arg}`)
    }
  }
  if (!options.list) throw new Error('--list is required')
  return options
}

/** Writes the list's subscribed members to out as CSV, every page of the list; returns how many rows it wrote. */
export async function exportSubscribers(argv, { client, out }) {
  const options = parseArgs(argv)
  out.write(csvRow(COLUMNS))
  let count = 0
  for (let page = 1; ; page++) {
    const { members, totalPages } = await client.lists.members(options.list, { page, perPage: 500 })
    for (const member of members) {
      if (member.status !== 'subscribed') continue
      out.write(csvRow([member.email, member.name, member.subscribed_at]))
      count++
    }
    if (page >= totalPages) return count
  }
}
