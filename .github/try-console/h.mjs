// A test hook: writes the arguments it got and its stdin to a file in the --data-dir it was given.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const at = process.argv.indexOf('--data-dir');
const dir = at > 0 ? process.argv[at + 1] : process.env.TEMP;
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  mkdirSync(dir, { recursive: true });
  let event = 'unknown';
  try { event = JSON.parse(input).hook_event_name ?? 'unknown'; } catch {}
  writeFileSync(join(dir, `${event}-${Date.now()}.json`), JSON.stringify({ argv: process.argv, stdinKeys: Object.keys((() => { try { return JSON.parse(input); } catch { return {}; } })()), stdinBytes: input.length }, null, 1));
});
