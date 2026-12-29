// An issue's contents page, in the order the puzzles are printed.
export function contentsPage({ issue, title, puzzles }) {
  const rows = puzzles.map((one) => `<tr><td>${one.page}</td><td>${one.kind}: ${one.title}</td><td>${one.level}</td><td>${one.minutes} min</td><td>${one.setter}</td></tr>`)
  return [`<h1>Issue ${issue}: ${title}</h1>`, '<table>', '<tr><th>Page</th><th>Puzzle</th><th>Level</th><th>Time</th><th>Set by</th></tr>', ...rows, '</table>'].join('\n')
}
