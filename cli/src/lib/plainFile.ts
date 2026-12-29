import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'

/** The text of a small file another program or an earlier run wrote: a plain file only, never waited on, and no more than
 *  [max] bytes read. `other`: no plain file. `long`: past [max]. Throws the file system's own error. */
export function readPlainFile(path: string, max: number): { text: string } | 'other' | 'long' {
  // A plain open of a pipe waits for its writer, and the caller would never go on. Windows has neither.
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    if (!fstatSync(fd).isFile()) return 'other'
    // One byte past the limit tells a file at the limit from a longer one.
    const buffer = Buffer.alloc(max + 1)
    const length = readSync(fd, buffer, 0, buffer.length, 0)
    return length > max ? 'long' : { text: buffer.toString('utf8', 0, length) }
  } finally {
    closeSync(fd)
  }
}
