// A test hook: writes the arguments it got at once, then its stdin when that ends, in the --data-dir it was given.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const at = process.argv.indexOf('--data-dir');
const dir = at > 0 ? process.argv[at + 1] : join(process.env.TEMP ?? '.', 'h-no-data-dir');
const stamp = `${Date.now()}-${process.pid}`;
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, `argv-${stamp}.json`), JSON.stringify({ argv: process.argv }, null, 1));
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  let event = 'unknown';
  try { event = JSON.parse(input).hook_event_name ?? 'unknown'; } catch {}
  writeFileSync(join(dir, `stdin-${stamp}.json`), JSON.stringify({ event, stdinBytes: input.length }, null, 1));
});
setTimeout(() => process.exit(0), 3000);
