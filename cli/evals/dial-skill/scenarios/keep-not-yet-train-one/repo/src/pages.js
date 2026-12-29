import { kmOf } from './distance.js'

export function lengthOf(km) {
  return `${km.toFixed(1)} km`
}

/** The trails page: one section a trail. */
export function trailsPage(trails) {
  const sections = trails.map(({ id, name, grade, points }) => `  <section id="${id}">
    <h2>${name}</h2>
    <p>${lengthOf(kmOf(points))}, ${grade}</p>
  </section>`)
  return `<!doctype html>\n<title>Trails</title>\n<main>\n${sections.join('\n')}\n</main>\n`
}
