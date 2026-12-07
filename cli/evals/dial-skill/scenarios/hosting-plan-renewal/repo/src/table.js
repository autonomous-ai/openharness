import { daysUntil, formatExpiry } from './dates.js'

/** The sites table's lines, from `hostcarrow sites --json`. */
export function tableOf(sites, today = new Date()) {
  const rows = sites.map((one) => [one.site, one.host, `${one.disk_mb} MB`, `${formatExpiry(one.ssl_expires)} (${daysUntil(one.ssl_expires, today)} days)`])
  const head = ['SITE', 'HOST', 'DISK', 'SSL EXPIRES']
  const widths = head.map((_, i) => Math.max(head[i].length, ...rows.map((row) => row[i].length)))
  return [head, ...rows].map((row) => row.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd())
}
