import { data, report, wordOr } from './data.js'

// How wide a star may come out, in tenths of a pixel, before the frame is called blurred.
const SHARP = 35

const telescope = wordOr('node scripts/frames.js <telescope>')
const widths = data('frames')[telescope] ?? []
const sharp = widths.filter((width) => width <= SHARP).length
report(
  sharp * 2 < widths.length ? [`${telescope}: only ${sharp} of ${widths.length} frames sharp`] : [],
  `${telescope}: ${widths.length} frames, ${sharp} sharp, the best star ${Math.min(...widths) / 10} pixels wide`,
)
