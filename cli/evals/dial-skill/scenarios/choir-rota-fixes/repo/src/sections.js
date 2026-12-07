'use strict'

const SECTIONS = {
  S: 'Soprano', S1: 'Soprano', S2: 'Soprano',
  A: 'Alto', A1: 'Alto',
  T: 'Tenor', T1: 'Tenor', T2: 'Tenor',
  B: 'Bass', B1: 'Bass', B2: 'Bass',
}

/** How many active members sing in each section. */
function sectionCounts(members) {
  const counts = { Soprano: 0, Alto: 0, Tenor: 0, Bass: 0 }
  for (const member of members) {
    if (member.status !== 'active') continue
    const section = SECTIONS[member.voice_part]
    if (section) counts[section] += 1
  }
  return counts
}

module.exports = { sectionCounts }
