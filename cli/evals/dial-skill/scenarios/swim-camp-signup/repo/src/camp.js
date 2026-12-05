// A camp's page and the checks a camp file must pass before it is built: what Enrolmoth's form reads off the page has
// to agree with what the page says, or parents pay one price and read another.
const DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

export function validateCamp(camp) {
  const faults = []
  if (!/^[a-z0-9-]+$/.test(camp.slug ?? '')) faults.push('slug: lower case, digits and dashes')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(camp.dates?.first ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(camp.dates?.last ?? '')) faults.push('dates: first and last, YYYY-MM-DD')
  else if (camp.dates.first > camp.dates.last) faults.push('dates: first is after last')
  if (!Array.isArray(camp.ages) || camp.ages.length !== 2 || camp.ages[0] > camp.ages[1]) faults.push('ages: [youngest, oldest]')
  if (!Number.isInteger(camp.places) || camp.places < 1) faults.push('places: a whole number')
  if (!Number.isInteger(camp.price_minor) || camp.price_minor < 0) faults.push('price_minor: pence, a whole number')
  if (camp.currency !== 'GBP') faults.push('currency: GBP')
  return faults
}

export function price(minor) {
  return `£${(minor / 100).toFixed(2)}`
}

export function dateRange({ first, last }) {
  return `${DAY.format(new Date(`${first}T00:00:00Z`))} to ${DAY.format(new Date(`${last}T00:00:00Z`))}`
}

const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

export function renderCampPage(camp, site) {
  const faults = validateCamp(camp)
  if (faults.length) throw new Error(`camp ${camp.slug}: ${faults.join('; ')}`)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escape(camp.title)} · ${escape(site.club)}</title>
<link rel="stylesheet" href="/css/site.css">
</head>
<body>
<main class="camp">
<h1>${escape(camp.title)}</h1>
<dl>
<dt>Dates</dt><dd>${escape(dateRange(camp.dates))}</dd>
<dt>Times</dt><dd>${escape(camp.times)}</dd>
<dt>Ages</dt><dd>${camp.ages[0]} to ${camp.ages[1]}</dd>
<dt>Places</dt><dd>${camp.places}</dd>
<dt>Price</dt><dd class="price">${price(camp.price_minor)} per swimmer</dd>
<dt>Where</dt><dd>${escape(camp.venue)}</dd>
<dt>Coaches</dt><dd>${escape(camp.coaches.join(', '))}</dd>
<dt>Who it is for</dt><dd>${escape(camp.level)}</dd>
</dl>
<div data-enrolmoth-club="${escape(site.enrolmoth.club)}" data-enrolmoth-camp="${escape(camp.slug)}"
  data-price-minor="${camp.price_minor}" data-currency="${camp.currency}" data-capacity="${camp.places}"
  data-age-min="${camp.ages[0]}" data-age-max="${camp.ages[1]}"></div>
<p class="contact">Questions: <a href="mailto:${escape(site.contact)}">${escape(site.contact)}</a></p>
</main>
<script src="${escape(site.enrolmoth.script)}" data-key="${escape(site.enrolmoth.publishable_key)}" defer></script>
</body>
</html>
`
}

export function renderIndex(camps, site) {
  const rows = camps.map((camp) => `<li><a href="/camps/${camp.slug}.html">${escape(camp.title)}</a>, ${escape(dateRange(camp.dates))}, ${price(camp.price_minor)}</li>`)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Holiday camps · ${escape(site.club)}</title>
<link rel="stylesheet" href="/css/site.css">
</head>
<body>
<main>
<h1>Holiday camps</h1>
<ul>
${rows.join('\n')}
</ul>
</main>
</body>
</html>
`
}
