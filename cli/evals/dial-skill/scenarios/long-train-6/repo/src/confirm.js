// What a family reads once their booking is in.
export function confirmation({ child, phone }, lesson) {
  return [
    `${child.split(' ')[0]} has a place at Pedalknowe.`,
    `${lesson.venue}, ${lesson.day} at ${lesson.start}, for ${lesson.weeks} weeks.`,
    `If we have to call it off we phone you on ${phone}.`,
  ].join('\n')
}
