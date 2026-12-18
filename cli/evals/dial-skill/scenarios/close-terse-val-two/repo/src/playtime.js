/** How long a save has been played, as its slot shows it. */
export function playtime(seconds) {
  const minutes = Math.floor(seconds / 60)
  return `${minutes}m`
}
