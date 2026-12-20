const minutes = (time) => {
  const [hours, mins] = time.split(':').map(Number)
  return hours * 60 + mins
}

// How long a volunteer was here, in hours, to the quarter.
export function hoursOf({ from, to }) {
  return Math.round((minutes(to) - minutes(from)) / 15) / 4
}
