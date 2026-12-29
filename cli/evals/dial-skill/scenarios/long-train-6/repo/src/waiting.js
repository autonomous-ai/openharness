// Who is waiting for a place in a lesson.
export function waitingFor(all, lesson) {
  return all.filter((one) => one.lesson === lesson).sort((a, b) => a.family.localeCompare(b.family))
}
