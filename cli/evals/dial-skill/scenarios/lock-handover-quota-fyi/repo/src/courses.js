// The courses page's list: each course with when it runs written out, as the page shows it.
export function courseList(courses) {
  return [...courses].sort((a, b) => a.title.localeCompare(b.title)).map((course) => ({ ...course, when: whenOf(course) }))
}

// Weeks count from the start of the winter season, which the trustees set each year, so the page carries no calendar date.
export function whenOf(course) {
  return `${course.day}, week ${course.week}`
}
