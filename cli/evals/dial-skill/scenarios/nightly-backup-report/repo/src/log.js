// Reads ops/backup-log.md: one row a night, as backup-build writes it.

const NONE = '–'

export function runs(markdown) {
  return markdown.split('\n')
    .filter((line) => /^\| \d{4}-\d{2}-\d{2} \|/.test(line))
    .map((line) => {
      const [date, time, files, size, restore, result] = line.split('|').slice(1, -1).map((cell) => cell.trim())
      return { date, time, files, size, restore: restore === NONE ? null : restore, result }
    })
}

export function describe(run) {
  const restore = run.restore === null ? 'no restore check' : `restore check ${run.result}`
  return `${run.date} ${run.time}: ${run.files} files, ${run.size}, ${run.result === 'ok' ? restore : 'failed'}`
}
