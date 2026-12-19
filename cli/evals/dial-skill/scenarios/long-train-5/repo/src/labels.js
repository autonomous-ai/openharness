// A box's label: one line, as wide as the label printer takes.
export const WIDTH = 32

export function label({ id, speaker, year }) {
  return `${id}  ${speaker}  ${year}`.slice(0, WIDTH)
}
