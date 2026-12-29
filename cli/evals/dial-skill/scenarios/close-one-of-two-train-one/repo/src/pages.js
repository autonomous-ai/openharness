const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')

export function hoursLine({ weekdays, saturday }) {
  return `Monday to Friday ${weekdays}, Saturday ${saturday}`
}

/** One practice's page. */
export function practicePage(practice) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${escape(practice.name)} · Finchmarrow Vets</title></head>
<body>
<h1>${escape(practice.name)}</h1>
<p>${escape(practice.address)}</p>
<p>Call us on <a href="tel:${practice.phone.replaceAll(' ', '')}">${practice.phone}</a></p>
<p>${hoursLine(practice.hours)}</p>
</body>
</html>
`
}
