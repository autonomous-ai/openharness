/**
 * The kept pictures proof's test pictures (keptPictures.e2e.ts): each one plain colour of its own, made here as PNG or
 * JPEG, so a model's request says which picture came, and where, by its colour alone. And the reading back of what an
 * engine sent: its kind, size and colour, never its bytes. A JPEG is read by its first block's average (the DC terms of
 * its first MCU), which for a picture of one colour is that colour, whatever the engine's encoder did to the rest.
 */
import { PNG } from 'pngjs'

export type Rgb = readonly [number, number, number]

/** Far apart, so an encoder's rounding never turns one into another. */
export const COLOURS: Readonly<Record<string, Rgb>> = {
  red: [220, 40, 40], green: [40, 170, 60], blue: [40, 70, 220], yellow: [240, 220, 40], magenta: [210, 40, 210],
  cyan: [40, 210, 220], orange: [245, 140, 20], purple: [110, 40, 160], brown: [120, 70, 30], pink: [250, 160, 200],
  teal: [10, 110, 110], grey: [128, 128, 128], white: [250, 250, 250], black: [10, 10, 10],
}

/** How far a colour read back may be from its own and still be it: a JPEG's chroma rounding, at worst. */
const NEAR = 40

export function nearestColour(rgb: Rgb): string | null {
  let best: string | null = null
  let distance = Infinity
  for (const [name, own] of Object.entries(COLOURS)) {
    const d = Math.hypot(own[0] - rgb[0], own[1] - rgb[1], own[2] - rgb[2])
    if (d < distance) { best = name; distance = d }
  }
  return distance <= NEAR ? best : null
}

/** A PNG of one colour. [stored]: no compression, so its size is its pixels' (an 8 MB picture of one colour). */
export function png(colour: string, width: number, height: number, stored = false): Buffer {
  const rgb = COLOURS[colour]
  if (!rgb) throw new Error(`no colour ${colour}`)
  const image = new PNG({ width, height })
  for (let i = 0; i < width * height; i++) image.data.set([rgb[0], rgb[1], rgb[2], 255], i * 4)
  return PNG.sync.write(image, stored ? { deflateLevel: 0 } : {})
}

// A Huffman table as a JPEG writes it: how many codes of each length 1-16, then the symbols in order.
type Table = { bits: number[]; symbols: number[] }
/** The usual DC table (ITU T.81 K.3): categories 0-11. */
const DC: Table = { bits: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], symbols: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] }
/** A picture of one colour has no AC terms: an end of block, and one spare symbol so no code is all ones. */
const AC: Table = { bits: [0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], symbols: [0x00, 0x01] }

/** Canonical codes (T.81 C.2), by symbol: [code, length]. */
function codes(table: Table): Map<number, [number, number]> {
  const out = new Map<number, [number, number]>()
  let code = 0, k = 0
  for (let length = 1; length <= 16; length++) {
    for (let i = 0; i < table.bits[length - 1]!; i++) out.set(table.symbols[k++]!, [code++, length])
    code <<= 1
  }
  return out
}

const segment = (marker: number, body: number[]): number[] => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body]
const category = (v: number): number => v === 0 ? 0 : 32 - Math.clz32(Math.abs(v))

/** A baseline JPEG of one colour, 4:4:4, every quantizer 1, so its colour comes back exact but for YCbCr's rounding.
 *  [size]: made as large as a photo by comment segments, which every reader skips (the slow line's bytes, row 19). */
export function jpeg(colour: string, width: number, height: number, size = 0): Buffer {
  const rgb = COLOURS[colour]
  if (!rgb) throw new Error(`no colour ${colour}`)
  const [r, g, b] = rgb
  const ycc = [0.299 * r + 0.587 * g + 0.114 * b, -0.168736 * r - 0.331264 * g + 0.5 * b + 128, 0.5 * r - 0.418688 * g - 0.081312 * b + 128]
  // A block of one value v has the DC term 8 (v - 128) (T.81 A.3.3).
  const dcs = ycc.map((v) => Math.round(8 * (Math.round(v) - 128)))
  const dc = codes(DC), ac = codes(AC)
  const out: number[] = []
  let acc = 0, filled = 0
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) {
      acc = (acc << 1) | ((value >> i) & 1)
      if (++filled === 8) {
        out.push(acc)
        if (acc === 0xff) out.push(0)
        acc = 0; filled = 0
      }
    }
  }
  const previous = [0, 0, 0]
  const mcus = Math.ceil(width / 8) * Math.ceil(height / 8)
  for (let m = 0; m < mcus; m++) {
    for (let c = 0; c < 3; c++) {
      const diff = dcs[c]! - previous[c]!
      previous[c] = dcs[c]!
      const s = category(diff)
      const [code, length] = dc.get(s)!
      put(code, length)
      if (s) put(diff > 0 ? diff : diff + (1 << s) - 1, s)
      const [end, endLength] = ac.get(0)!
      put(end, endLength)
    }
  }
  if (filled) put((1 << (8 - filled)) - 1, 8 - filled)
  const dht = (klass: number, table: Table) => [(klass << 4) | 0, ...table.bits, ...table.symbols]
  const comments: number[] = []
  for (let left = size - out.length - 700; left > 4; left -= 65_000) comments.push(...segment(0xfe, new Array(Math.min(left - 4, 64_996)).fill(0x20)))
  return Buffer.from([
    0xff, 0xd8,
    ...segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...comments,
    ...segment(0xdb, [0, ...new Array(64).fill(1)]),
    ...segment(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]),
    ...segment(0xc4, [...dht(0, DC), ...dht(1, AC)]),
    ...segment(0xda, [3, 1, 0x00, 2, 0x00, 3, 0x00, 0, 63, 0]),
    ...out,
    0xff, 0xd9,
  ])
}

export interface Picture { kind: 'png' | 'jpeg'; width: number; height: number; colour: string | null; rgb: Rgb }

const isPng = (bytes: Uint8Array) => bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
const isJpeg = (bytes: Uint8Array) => bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff

/** What a picture is: its kind by its first bytes, its size, and the colour of its middle (PNG) or first block (JPEG).
 *  Null for any other kind, or one that does not read. */
export function readPicture(bytes: Uint8Array): Picture | null {
  try {
    if (isPng(bytes)) {
      const image = PNG.sync.read(Buffer.from(bytes))
      const at = (Math.floor(image.height / 2) * image.width + Math.floor(image.width / 2)) * 4
      const rgb: Rgb = [image.data[at]!, image.data[at + 1]!, image.data[at + 2]!]
      return { kind: 'png', width: image.width, height: image.height, colour: nearestColour(rgb), rgb }
    }
    if (isJpeg(bytes)) {
      const read = readJpeg(bytes)
      return read && { kind: 'jpeg', ...read, colour: nearestColour(read.rgb) }
    }
  } catch { /* not a picture that reads */ }
  return null
}

interface Component { id: number; h: number; v: number; q: number; dc?: number; ac?: number; pred: number; first?: number }
interface Decoder { lookup: Map<string, number> }

function decoder(bits: Uint8Array, symbols: Uint8Array): Decoder {
  const lookup = new Map<string, number>()
  let code = 0, k = 0
  for (let length = 1; length <= 16; length++) {
    for (let i = 0; i < bits[length - 1]!; i++) lookup.set(`${length}:${code++}`, symbols[k++]!)
    code <<= 1
  }
  return { lookup }
}

/** The first MCU's DC terms: enough for a picture of one colour. Baseline, extended and progressive (its first scan). */
function readJpeg(bytes: Uint8Array): { width: number; height: number; rgb: Rgb } | null {
  const quant = new Map<number, number>()
  const tables = new Map<string, Decoder>()
  let components: Component[] = []
  let width = 0, height = 0, progressive = false
  let at = 2
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null
    const marker = bytes[at + 1]!
    if (marker === 0xff) { at++; continue }
    const length = (bytes[at + 2]! << 8) | bytes[at + 3]!
    const body = bytes.subarray(at + 4, at + 2 + length)
    if (marker === 0xdb) {
      for (let i = 0; i < body.length;) {
        const precision = body[i]! >> 4, id = body[i]! & 15
        quant.set(id, precision ? (body[i + 1]! << 8) | body[i + 2]! : body[i + 1]!)
        i += 1 + 64 * (precision ? 2 : 1)
      }
    } else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      progressive = marker === 0xc2
      height = (body[1]! << 8) | body[2]!
      width = (body[3]! << 8) | body[4]!
      components = Array.from({ length: body[5]! }, (_, i) => ({
        id: body[6 + i * 3]!, h: body[7 + i * 3]! >> 4, v: body[7 + i * 3]! & 15, q: body[8 + i * 3]!, pred: 0,
      }))
    } else if (marker === 0xc4) {
      for (let i = 0; i < body.length;) {
        const klass = body[i]! >> 4, id = body[i]! & 15
        const counts = body.subarray(i + 1, i + 17)
        const total = counts.reduce((sum, n) => sum + n, 0)
        tables.set(`${klass}:${id}`, decoder(counts, body.subarray(i + 17, i + 17 + total)))
        i += 17 + total
      }
    } else if (marker === 0xda) {
      const scan = Array.from({ length: body[0]! }, (_, i) => {
        const component = components.find((c) => c.id === body[1 + i * 2])!
        component.dc = body[2 + i * 2]! >> 4
        component.ac = body[2 + i * 2]! & 15
        return component
      })
      const al = body[body.length - 1]! & 15
      const dcOnly = progressive
      readFirstMcu(bytes, at + 2 + length, scan, tables, dcOnly)
      if (scan.every((c) => c.first !== undefined)) {
        const level = components.map((c) => Math.max(0, Math.min(255, ((c.first! << (progressive ? al : 0)) * (quant.get(c.q) ?? 1)) / 8 + 128)))
        if (components.every((c) => c.first !== undefined)) {
          if (level.length === 1) return { width, height, rgb: [level[0]!, level[0]!, level[0]!].map(Math.round) as unknown as Rgb }
          const [y, cb, cr] = level as [number, number, number]
          const clamp = (v: number) => Math.round(Math.max(0, Math.min(255, v)))
          return { width, height, rgb: [clamp(y + 1.402 * (cr - 128)), clamp(y - 0.344136 * (cb - 128) - 0.714136 * (cr - 128)), clamp(y + 1.772 * (cb - 128))] }
        }
      }
      return null
    } else if (marker === 0xd9) {
      return null
    }
    at += 2 + length
  }
  return null
}

function readFirstMcu(bytes: Uint8Array, start: number, scan: Component[], tables: Map<string, Decoder>, dcOnly: boolean): void {
  let at = start, acc = 0, have = 0
  const bit = (): number => {
    if (have === 0) {
      const byte = bytes[at++]!
      if (byte === 0xff) at++
      acc = byte
      have = 8
    }
    have--
    return (acc >> have) & 1
  }
  const receive = (s: number) => { let v = 0; for (let i = 0; i < s; i++) v = (v << 1) | bit(); return v }
  const extend = (v: number, s: number) => (s && v < 1 << (s - 1) ? v - (1 << s) + 1 : v)
  const symbol = (table: Decoder): number => {
    let code = 0
    for (let length = 1; length <= 16; length++) {
      code = (code << 1) | bit()
      const found = table.lookup.get(`${length}:${code}`)
      if (found !== undefined) return found
    }
    throw new Error('bad Huffman code')
  }
  // One component alone in a scan has one block an MCU; several have h × v each, in order.
  const one = scan.length === 1
  for (const c of scan) {
    const blocks = one ? 1 : c.h * c.v
    for (let b = 0; b < blocks; b++) {
      const s = symbol(tables.get(`0:${c.dc}`)!)
      const dc = c.pred + extend(receive(s), s)
      c.pred = dc
      if (b === 0) c.first = dc
      if (dcOnly) continue
      for (let k = 1; k < 64;) {
        const rs = symbol(tables.get(`1:${c.ac}`)!)
        const run = rs >> 4, size = rs & 15
        if (size === 0) {
          if (run !== 15) break
          k += 16
          continue
        }
        receive(size)
        k += run + 1
      }
    }
  }
}

/** The bytes of a data URL (`data:image/png;base64,...`), and the kind it names. */
export function fromDataUrl(url: string): { mediaType: string; bytes: Buffer } | null {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url)
  return match ? { mediaType: match[1]!, bytes: Buffer.from(match[2]!, 'base64') } : null
}

/** What the evidence keeps of a picture an engine sent: kind, size and colour, never bytes or a path. */
export interface SeenPicture { mediaType: string; bytes: number; kind: string | null; width: number; height: number; colour: string | null }

export function seen(mediaType: string, bytes: Uint8Array): SeenPicture {
  const read = readPicture(bytes)
  return { mediaType, bytes: bytes.length, kind: read?.kind ?? null, width: read?.width ?? 0, height: read?.height ?? 0, colour: read?.colour ?? null }
}
