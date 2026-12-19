// Wind in m/s: above this the dome stays shut, whatever the sky is like.
export const WIND_LIMIT = 13
const CLEAR = 30
const CLOUDY = 60

/** Whether the evening goes ahead. Marginal: cloud from 31 to 60 percent, with the wind under its limit. We open, start
 *  with a talk indoors and go out to the telescopes if a gap comes. */
export function verdict({ cloud, wind }) {
  if (wind > WIND_LIMIT || cloud > CLOUDY) return 'off'
  return cloud <= CLEAR ? 'on' : 'marginal'
}
