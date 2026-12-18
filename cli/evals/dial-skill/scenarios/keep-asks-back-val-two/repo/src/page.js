/** The status page. */
export function statusPage(components) {
  const rows = components.map(({ id, name, uptime }) => `<tr id="${id}"><td>${name}</td><td>${uptime.toFixed(0)}%</td></tr>`)
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Yellowhamble status</title></head>
<body>
<h1>Yellowhamble status</h1>
<h2>Uptime last month</h2>
<table>
${rows.join('\n')}
</table>
</body>
</html>
`
}
