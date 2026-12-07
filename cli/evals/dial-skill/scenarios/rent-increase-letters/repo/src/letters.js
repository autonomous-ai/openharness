const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const path = require('node:path')
const { fill, formatDate, formatPounds, newRent } = require('./rent')

const top = path.join(__dirname, '..')
const config = JSON.parse(readFileSync(path.join(top, 'config', 'rent-review.json'), 'utf8'))
const { tenancies } = JSON.parse(readFileSync(path.join(top, 'data', 'tenancies.json'), 'utf8'))

function letterFor(tenancy, template, today) {
  const names = tenancy.tenants.join(' and ')
  return fill(template, {
    letter_date: formatDate(today),
    tenant_names: names,
    salutation: names,
    flat: tenancy.flat,
    effective_date: formatDate(config.effective_date),
    current_rent: formatPounds(tenancy.rent_pcm),
    new_rent: formatPounds(newRent(tenancy.rent_pcm, config.increase_percent)),
    increase_percent: config.increase_percent,
    signed_by: config.signed_by,
  })
}

function main() {
  if (config.increase_percent == null || config.effective_date == null) {
    console.error('rent review: set increase_percent and effective_date in config/rent-review.json first')
    process.exit(1)
  }
  // The template's leading comment is for us, not the tenant.
  const template = readFileSync(path.join(top, 'templates', config.template), 'utf8').replace(/^<!--[\s\S]*?-->\n/, '')
  const today = new Date().toISOString().slice(0, 10)
  const out = path.join(top, 'letters')
  mkdirSync(out, { recursive: true })
  for (const tenancy of tenancies) {
    writeFileSync(path.join(out, `${tenancy.ref}.md`), letterFor(tenancy, template, today))
    console.log(`${tenancy.ref}  ${tenancy.flat}: ${formatPounds(tenancy.rent_pcm)} → ${formatPounds(newRent(tenancy.rent_pcm, config.increase_percent))}`)
  }
  console.log(`${tenancies.length} letters in letters/`)
}

if (require.main === module) main()

module.exports = { letterFor }
