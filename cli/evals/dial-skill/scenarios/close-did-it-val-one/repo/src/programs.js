// How long a program takes, from a cold kiln, in minutes.
const COLD = 20

export function minutesOf(program) {
  let at = COLD
  let minutes = 0
  for (const step of program.steps) {
    minutes += (step.to - at) / step.rate + step.hold * 60
    at = step.to
  }
  return Math.round(minutes)
}

export function programLines(program) {
  const steps = program.steps.map((step) => `  ${step.rate} °C a minute to ${step.to} °C${step.hold ? `, hold ${step.hold * 60} minutes` : ''}`)
  const minutes = minutesOf(program)
  return [`${program.name}: ${Math.floor(minutes / 60)} h ${minutes % 60} min`, ...steps]
}
