// The pairs of lessons on one day that run at the same time.
import { minutesOf } from './times.js'

const end = (lesson) => minutesOf(lesson.start) + lesson.minutes

export function overlaps(lessons) {
  return lessons.flatMap((a, i) => lessons.slice(i + 1)
    .filter((b) => a.day === b.day && minutesOf(a.start) < end(b) && minutesOf(b.start) < end(a)).map((b) => [a, b]))
}
