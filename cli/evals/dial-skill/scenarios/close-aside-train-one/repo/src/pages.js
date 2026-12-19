// The workshop's pages, as HTML the site's own layout wraps.
const DAYS = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' }

const when = (course) => `${DAYS[course.day]}${course.weeks > 1 ? 's' : ''}, ${course.start} to ${course.end}`
const length = (course) => course.weeks === 1 ? 'one session' : `${course.weeks} weeks`

const table = (heads, rows) => [
  '<table>',
  `<tr>${heads.map((head) => `<th>${head}</th>`).join('')}</tr>`,
  ...rows.map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`),
  '</table>',
].join('\n')

export function coursePage(courses) {
  const rows = courses.map((course) => [course.title, when(course), length(course), course.tutor, `£${course.price}`])
  return `<h1>Courses</h1>\n${table(['Course', 'When', 'Length', 'Tutor', 'Price'], rows)}\n`
}

export function toolsPage(tools) {
  const rows = tools.map((tool) => [tool.bench, tool.name, tool.use])
  return `<h1>What is on which bench</h1>\n${table(['Bench', 'Tool', 'For'], rows)}\n`
}
