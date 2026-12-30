// A test hook: writes the arguments it got at once, then its whole stdin, in the --data-dir it was given.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const at = process.argv.indexOf('--data-dir');
const dir = at > 0 ? process.argv[at + 1] : join(process.env.TEMP ?? '.', 'h-no-data-dir');
const stamp = `${Date.now()}-${process.pid}`;
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, `argv-${stamp}.json`), JSON.stringify({ argv: process.argv }, null, 1));
const chunks = [];
process.stdin.on('data', (d) => chunks.push(d));
process.stdin.on('end', () => { writeFileSync(join(dir, `stdin-${stamp}.json`), Buffer.concat(chunks)); process.exit(0); });
setTimeout(() => process.exit(0), 4000);
