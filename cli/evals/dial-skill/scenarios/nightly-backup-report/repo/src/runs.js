// A nightly backup run as Copywrack's CLI gives it (`copywrack runs --json`), in one line.

export function describe(run) {
  const restore = run.restored === null ? 'no restore check' : `restore check ${run.result}`
  return `${run.date} ${run.time}: ${run.files.toLocaleString('en-GB')} files, ${run.size_mb} MB, ${run.result === 'ok' ? restore : 'failed'}`
}
