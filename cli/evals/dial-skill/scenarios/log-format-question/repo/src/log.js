// One JSON object a line, the shape Logfennick parses (CONTRIBUTING.md). `write` is injected so the tests can read
// the lines.
export function createLog(service, { write = (line) => process.stdout.write(line), now = () => new Date() } = {}) {
  const line = (level) => (msg, fields = {}) => write(`${JSON.stringify({ time: now().toISOString(), level, msg, service, ...fields })}\n`)
  return { info: line('info'), warn: line('warn'), error: line('error') }
}
