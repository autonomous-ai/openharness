// Each stage's sets, earliest first, from the running order's "- HH:MM name" lines.
function sets(markdown) {
  return markdown.split('\n').filter((line) => /^- \d\d:\d\d /.test(line)).map((line) => ({ at: line.slice(2, 7), name: line.slice(8) }))
}

module.exports = { sets }
