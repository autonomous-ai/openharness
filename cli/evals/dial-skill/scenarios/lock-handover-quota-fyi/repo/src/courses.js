// The courses page's list: each course with its date written out, as the page shows it.
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

export function courseList(courses) {
  return [...courses].sort((a, b) => a.title.localeCompare(b.title)).map((course) => ({ ...course, when: longDate(course.date) }))
}

// "2027-01-16" as "16 January 2027"; dates are calendar days, so no time zone is involved.
export function longDate(iso) {
  const [year, month, day] = iso.split('-').map(Number)
  return `${day} ${MONTHS[month - 1]} ${year}`
}
