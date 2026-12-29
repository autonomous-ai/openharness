// The sheet an instructor takes along: one line a child.
export function register(lesson, bookings) {
  const lines = bookings.filter((one) => one.lesson === lesson.id)
    .map(({ child, age, phone, medical }) => `[ ] ${child.padEnd(18)}${String(age).padEnd(4)}${(phone ?? 'no phone').padEnd(16)}${medical ?? ''}`.trimEnd())
  return [`${lesson.venue}, ${lesson.day} ${lesson.start}, ${lesson.instructor.trim()}`, ...lines].join('\n')
}
