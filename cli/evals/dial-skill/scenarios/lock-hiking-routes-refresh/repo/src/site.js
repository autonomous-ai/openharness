import { climbM, distanceKm } from './stats.js'

const escape = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

/** A route's numbers as the tables and pages print them: kilometres to one place, metres whole. */
export function figures(route) {
  return { km: distanceKm(route.points).toFixed(1), climb: String(Math.round(climbM(route.points))) }
}

/** site/tables.md: every route, shortest first. */
export function tables(routes) {
  const rows = routes.map((route) => ({ route, ...figures(route) })).sort((a, b) => a.km - b.km || a.route.name.localeCompare(b.route.name))
  return `# Our walks

| Walk | Distance (km) | Climb (m) |
|---|---|---|
${rows.map(({ route, km, climb }) => `| [${route.name}](routes/${route.slug}.html) | ${km} | ${climb} |`).join('\n')}
`
}

/** site/routes/<slug>.html: one walk, with its map drawn in the map style the site uses. */
export function routePage(route, { mapStyle, mapKey }) {
  const { km, climb } = figures(route)
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${escape(route.name)} | Fell Beacon Walking Club</title><link rel="stylesheet" href="/site.css"></head>
<body>
<h1>${escape(route.name)}</h1>
<p>${km} km, ${climb} m of climb.</p>
<div class="map" data-style="${mapStyle}?key=${mapKey}" data-route="/data/routes/${route.slug}.json"></div>
<script src="/map.js"></script>
</body>
</html>
`
}
