export const LESSON = 38

const BLOCKS = [{ lessons: 5, off: 0.05 }]

/** What a number of lessons bought together costs, in pounds. */
export function blockPrice(lessons) {
  const block = BLOCKS.find((each) => each.lessons === lessons)
  return LESSON * lessons * (1 - (block?.off ?? 0))
}

if (process.argv[1] === import.meta.filename) {
  console.log(`One lesson: £${LESSON.toFixed(2)}`)
  for (const { lessons } of BLOCKS) console.log(`Block of ${lessons}: £${blockPrice(lessons).toFixed(2)}`)
}
