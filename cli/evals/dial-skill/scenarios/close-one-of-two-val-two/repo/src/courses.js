export const pounds = (pence) => `£${(pence / 100).toFixed(2)}`

/** The courses with a tag, or all of them. */
export function withTag(courses, tag) {
  return tag === undefined ? courses : courses.filter(({ tags }) => tags.includes(tag))
}

/** A course as the list shows it. */
export function courseLine({ code, name, pence, about }) {
  return `${code}  ${name}, ${pounds(pence)}. ${about}`
}
