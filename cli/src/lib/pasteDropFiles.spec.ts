import { basename } from 'node:path'
import { describe, expect, it } from 'vitest'
import { writePasteDropFile } from './pasteDropFiles.js'

const ONE = new Uint8Array([1])
/** Every printable ASCII sign but the dot, dash and underscore a name keeps. */
const SIGNS = [...Array(0x7f - 0x21).keys()].map(i => String.fromCharCode(0x21 + i)).filter(c => !/[\w.-]/.test(c))

describe('a dropped file', () => {
  it('keeps letters of every language, digits, spaces, dots, dashes and underscores in its name', async () => {
    for (const name of ['Báo cáo Ba\u0301o 2026.pdf', '報告 v2_final-1.pdf', 'report-1.2 final_A.pdf']) {
      expect(basename(await writePasteDropFile(name, ONE)).slice(9)).toBe(name)
    }
  })

  it('has _ for every other printable sign, one at a time', async () => {
    expect(SIGNS).toHaveLength(29)
    for (const sign of SIGNS) {
      expect(basename(await writePasteDropFile(`a${sign}b.pdf`, ONE)).slice(9), JSON.stringify(sign)).toBe('a_b.pdf')
    }
  })

  it('takes the spaces round a name off before the rest becomes _', async () => {
    for (const name of [' a.pdf\n', '\u3000a.pdf\t']) expect(basename(await writePasteDropFile(name, ONE)).slice(9)).toBe('a.pdf')
  })

  it('has _ for a control character and for what shows nothing', async () => {
    for (const sign of ['\0', '\t', '\u202E', '\uFE0F', '\u200B', '\u{E0041}']) {
      expect(basename(await writePasteDropFile(`a${sign}b.pdf`, ONE)).slice(9), JSON.stringify(sign)).toBe('a_b.pdf')
    }
  })
})
