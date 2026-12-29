/** The sheet that goes into each box. */
export function careSheet({ name, width_cm: width, repeat_cm: repeat, match }) {
  return [
    name,
    `Width ${width} cm. Pattern repeat ${repeat} cm, ${match} match.`,
    '',
    'Check that every roll has the same batch number before you cut.',
    'Paste the the wall, not the paper. Hang at once and smooth from the middle.',
    'Wipe marks with a damp sponge. Do not scrub.',
    '',
  ].join('\n')
}
