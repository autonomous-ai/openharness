import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Whether this account may link to a file: Windows lets it only with Developer Mode or as an administrator (Window of Tim,
 *  #3815), and a person there with neither has no such link to write through. To a folder anyone may, by a junction. */
export const canLinkFiles = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'file-link-'))
  try { writeFileSync(join(dir, 'f'), ''); symlinkSync(join(dir, 'f'), join(dir, 'l'), 'file'); return true } catch { return false }
  finally { rmSync(dir, { recursive: true, force: true }) }
})()
