// What every page of the site has round it.
export function layout(body) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Cluehollin</title></head>
<body>
${body}
<footer>Cluehollin, a magazine of puzzles. Out every Thursday.</footer>
</body>
</html>
`
}
