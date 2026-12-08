// npx tsx evals/dial-skill/seen.ts <flow> <base> <candidate>: holdout5's regression read of a new text against its base,
// case by case in crowd, and the ship gate's needless and line_ok lines (lib/seen.ts). It runs nothing. Exit 0 on a
// pass, 1 on a fail (a worse case or a failed gate) or a read of no case, 2 on a usage error or a missing variant.
import { realpathSync } from 'node:fs'
import { seenRead, seenTable, type SeenRead } from './lib/seen.js'

const USAGE = 'usage: npx tsx evals/dial-skill/seen.ts <flow> <base> <candidate>'

type Say = (line: string) => void

/** The command, apart from the process, so its spec runs it with no child: the kit's scan lists every start. */
export function main(args: string[], out: Say, err: Say): number {
  if (args.length !== 3 || args.some((arg) => !arg)) {
    err(USAGE)
    return 2
  }
  const [flow, base, candidate] = args
  let read: SeenRead
  try {
    read = seenRead(flow, base, candidate)
  } catch (error) {
    err((error as Error).message)
    return 2
  }
  out(seenTable(read))
  return read.pass ? 0 : 1
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) process.exit(main(process.argv.slice(2), console.log, console.error))
