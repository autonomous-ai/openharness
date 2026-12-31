// Pushing a firmware image to the dial over the cable it is already talking on.
//
// The dial has no WiFi, so it cannot fetch its own updates any more. The daemon does it instead: it reads
// the SAME published manifest the device used to poll (`harness/esp32/ota/metadata.json` on GCS), caches
// the image, and offers it over the wire. Nothing about the release pipeline changes — `make
// upload-circle` still publishes, and this only changes WHO downloads.
//
// Deliberately NOT bundled into this CLI's own build. The sibling product does bundle its panel image, and
// it bought a trap with it: "different from mine" is a comparison, not an ordering, so an app build from
// two days earlier silently flashed a freshly-built panel BACK to the older image, twice, before anyone
// noticed. Reading the published manifest makes the newest release the reference for everyone.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** What the manifest says about one board's current release. */
export interface FirmwareRelease {
  version: string
  url: string
  sha256: string
  size: number
}

/** The round dial's key in the shared manifest. Other boards and the CLI itself live in the same file. */
export const CIRCLE_OTA_KEY = 'commander'

/** Harness Pro's. A different SoC entirely — an image from either key bricks the other board. */
export const PRO_OTA_KEY = 'harness-pro'

/** Harness Max's manifest entry: the Pro's chip and sources, its own panel and pins, never the Pro's image. */
export const MAX_OTA_KEY = 'harness-max'

/** The ESP32-P4 boards, by their hello's `board`. */
export type P4Board = 'pro' | 'max'

/** Where the reason is the P4 and its USB-Serial-JTAG (bytes lost host to device, a reset over the cable, a firmware
 *  transfer), a Max is treated as the Pro. */
export function isP4Board(board: string | undefined | null): board is P4Board {
  return board === 'pro' || board === 'max'
}

/**
 * Which manifest entry belongs to the board that just greeted us, or null for "do not offer anything".
 *
 * THIS IS A SAFETY GATE, NOT A LOOKUP. Until the Pro existed there was one board, so the caller could
 * omit the key and take the default; now there are two, built for different silicon, and an ESP32-S3
 * image written to an ESP32-P4 is a device that will not boot — and cannot be recovered over the cable,
 * because the cable is the firmware that just stopped running. So an unrecognised board gets nothing.
 *
 * The `hw` string is what the device puts in its hello (`board()->name`, cable_client.c).
 *
 * ABSENT IS THE DIAL, deliberately, and it is the one case where guessing is right: the field has been
 * in the protocol since before the Pro was designed, so a device that does not send it is a build old
 * enough to predate it — which can only be a dial. Refusing those would stop updates reaching exactly
 * the devices most in need of one.
 */
export function otaKeyForBoard(hw: string | undefined | null): string | null {
  if (!hw) return CIRCLE_OTA_KEY
  switch (hw) {
    // Every name the dial firmware gives its board (board_table.c): the touch chip that answered at boot, or
    // none, and whether the PMIC did. One S3 image runs them all and detects the board itself, so each is the
    // dial (#5669: a dial that read `notouch` was offered nothing and stayed on 0.1.0).
    case 'cst9217':
    case 'cst9217+axp2101':
    case 'cst816s':
    case 'cst816s+axp2101':
    case 'notouch':
    case 'notouch+axp2101':
      return CIRCLE_OTA_KEY
    case 'harness-pro':
      return PRO_OTA_KEY
    default:
      return null
  }
}

/**
 * The manifest entry for a device by its whole hello. The Pro takes an image only when it says it can
 * (`board: "pro"` and `ota: "v1"`); any other Pro is offered nothing. A Max likewise, from its own entry: its
 * `board`, not its `hw`, picks the image. The old Player-1 Pro build also says
 * hw "harness-pro" but has no board, and is never offered an image.
 */
export function otaKeyFor(hw: string | undefined, board: string | undefined, ota: string | undefined): string | null {
  if (board === 'pro') return ota === 'v1' ? PRO_OTA_KEY : null
  if (board === 'max') return ota === 'v1' ? MAX_OTA_KEY : null
  const key = otaKeyForBoard(hw)
  return key === PRO_OTA_KEY ? null : key
}

/** A round dial by its hello: it names a board this knows, and no `board`, which a Pro and a Max do. */
export function isRoundDial(hw: string | undefined, board: string | undefined): boolean {
  return !!hw && !board && otaKeyForBoard(hw) === CIRCLE_OTA_KEY
}

/**
 * Whether `published` should be offered to a dial running `running`.
 *
 * Two rules, both learned from the sibling firmware:
 *
 *  - **A dev build is never touched.** ESP-IDF stamps `git describe` when a project sets no PROJECT_VER,
 *    so a locally-flashed image self-describes as something like `v0.3.38-36-gbc64073-dirty`. Offering the
 *    published image to that is the "flashed back to yesterday's build and nothing looked broken" failure:
 *    `idf.py flash` says Done, and seconds later the dial is running the release again.
 *  - **Strictly newer only.** Equal is nothing to do; older is someone else's decision to roll back, made
 *    by publishing, not by whichever daemon happens to be plugged in.
 */
export function shouldOffer(running: string, published: string): boolean {
  // The manifest and the hello are both outside JSON: a version that is no string is no offer, not a throw.
  if (typeof running !== 'string' || typeof published !== 'string') return false
  const clean = /^v?(\d+)\.(\d+)\.(\d+)$/
  const a = clean.exec(running.trim())
  const b = clean.exec(published.trim())
  if (!a || !b) return false
  for (let i = 1; i <= 3; i++) {
    const mine = Number(a[i])
    const theirs = Number(b[i])
    if (theirs > mine) return true
    if (theirs < mine) return false
  }
  return false
}

/**
 * A manifest read that answered: its release for the key, or `release: null` when it has none. `refused` says
 * which field of an entry that is there failed its shape, and `entry` is that entry as read (its JSON), so the
 * host logs each distinct bad entry once.
 */
export type ReleaseRead = { release: FirmwareRelease; refused?: undefined; entry?: undefined }
  | { release: null; refused?: string; entry?: string }

/** The sha256 the image's digest is compared with: `digest('hex')` is lowercase, so an upper-case one never matches. */
const SHA256_HEX = /^[0-9a-f]{64}$/

/** A value's kind for a refusal: typeof's word (`undefined` when missing), null and an array told apart from an object. */
function kindOf(v: unknown): string {
  if (v === null) return 'null'
  return Array.isArray(v) ? 'array' : typeof v
}

/** Why an entry cannot be offered, by the shape of every field the offer path reads, or null when it can. */
function refuseEntry(entry: unknown): string | null {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return `entry: ${kindOf(entry)}`
  const e = entry as Record<string, unknown>
  for (const field of ['version', 'url'] as const) {
    if (typeof e[field] !== 'string') return `${field}: ${kindOf(e[field])}`
    if (!e[field]) return `${field}: empty`
  }
  if (typeof e.sha256 !== 'string') return `sha256: ${kindOf(e.sha256)}`
  if (!SHA256_HEX.test(e.sha256)) return 'sha256: not 64 lowercase hex'
  if (typeof e.size !== 'number') return `size: ${kindOf(e.size)}`
  if (!Number.isSafeInteger(e.size) || e.size <= 0) return 'size: not a positive integer'
  return null
}

/**
 * Read the manifest for one key: a ReleaseRead when it was read, with `release: null` when it has no entry for
 * the key or refuses the one there, and null when it is unreachable or its answer is bad.
 * The two nulls differ for the host: a manifest that has no entry yet is an answer it may keep, a failed read
 * is not (see DaemonCableHost.firmwareFor). A refused entry is an answer too: reading it again changes nothing
 * until someone publishes again.
 */
export async function readRelease(manifestUrl: string, key = CIRCLE_OTA_KEY): Promise<ReleaseRead | null> {
  try {
    // A cached copy is exactly the thing that makes a release look like it did not happen, and this
    // runtime's fetch has no `cache` option — so the URL carries the buster instead.
    const bust = manifestUrl.includes('?') ? '&' : '?'
    const res = await fetch(`${manifestUrl}${bust}t=${Date.now()}`)
    if (!res.ok) return null
    const all: unknown = await res.json()
    // A body that parses but is no manifest (null, an array, a string) is as bad as one that does not parse.
    if (!all || typeof all !== 'object' || Array.isArray(all)) return null
    const entry = (all as Record<string, unknown>)[key]
    // A key set to null says "nothing published" as plainly as a key left out.
    if (entry === undefined || entry === null) return { release: null }
    const refused = refuseEntry(entry)
    if (refused) return { release: null, refused, entry: JSON.stringify(entry) }
    const { version, url, sha256, size } = entry as FirmwareRelease
    return { release: { version, url, sha256, size } }
  } catch {
    return null
  }
}

/** Read the published release for the dial, or null when the manifest is unreachable or has no entry. */
export async function fetchRelease(manifestUrl: string, key = CIRCLE_OTA_KEY): Promise<FirmwareRelease | null> {
  return (await readRelease(manifestUrl, key))?.release ?? null
}

/**
 * Fetch the image, from the cache when it is already there and verified.
 *
 * The hash is checked on every load, not only after a download: a truncated file on disk (a laptop that
 * slept mid-download) would otherwise be pushed to the dial, which would then reject it after spending
 * three minutes and an erase cycle receiving it.
 *
 * A failure says why, for the host's log line: never the URL, whose query can be a signature.
 */
export async function loadImage(release: FirmwareRelease, cacheDir: string, key = CIRCLE_OTA_KEY): Promise<{ image: Buffer } | { image: null; reason: string }> {
  const path = join(cacheDir, `${key}-${release.version}.bin`)
  const failure = (buf: Buffer): string | null => {
    if (buf.length !== release.size) return `size mismatch (${buf.length} B, expected ${release.size} B)`
    return createHash('sha256').update(buf).digest('hex') === release.sha256 ? null : 'sha256 mismatch'
  }

  const cached = await readFile(path).catch(() => null)
  if (cached && !failure(cached)) return { image: cached }

  const res = await fetch(release.url).catch(() => null)
  if (!res) return { image: null, reason: 'download failed' }
  if (!res.ok) return { image: null, reason: `HTTP ${res.status}` }
  // A body that breaks off mid-download is the same failure as one that never started.
  const fresh = await res.arrayBuffer().then((body) => Buffer.from(body), () => null)
  if (!fresh) return { image: null, reason: 'download failed' }
  const bad = failure(fresh)
  if (bad) return { image: null, reason: bad }

  await mkdir(cacheDir, { recursive: true }).catch(() => {})
  await writeFile(path, fresh).catch(() => {})
  return { image: fresh }
}

/**
 * One transfer in flight: slices, and the credit the dial's acks release.
 *
 * THE THREE NUMBERS ARE ONE DECISION — see docs/specs/cable-protocol.md §7 in autonomous-code. The
 * ESP32-S3 USB Serial/JTAG peripheral has NO back-pressure: its ISR drains the hardware FIFO
 * unconditionally and drops whatever does not fit its ring, silently, with no NAK and no short write.
 * Sending faster than the dial reads does not slow this side down, it shreds the stream. The dial's reader
 * task is also its flash writer, so it is blocked for ~16 ms per slice with nothing draining the port.
 *
 * Measured on hardware by the sibling firmware: a 128 KB window with an ack every 64 KB wrote 0 of
 * 1,342,160 bytes.
 */
export const FW_SLICE_BYTES = 8192
export const FW_WINDOW_BYTES = 16 * 1024
/** Data bytes per slice when each frame leads with a u32 LE offset (Pro): the frame still fits CABLE_MAX_PAYLOAD. */
export const FW_SLICE_DATA_WITH_OFFSET = FW_SLICE_BYTES - 4
/** Rewinds one transfer may ask for before it is abandoned. */
export const FW_MAX_RESENDS = 200

export class FirmwareTransfer {
  private acked = 0
  private offset = 0
  private done = false
  private pumping = false
  private resends = 0
  private readonly sliceBytes: number

  constructor(
    private readonly image: Buffer,
    readonly version: string,
    private readonly sendSlice: (slice: Buffer) => Promise<void>,
    private readonly log: (line: string) => void,
    /** `offsets`: every slice is `u32 LE offset + data` so the device can ask for a resend (Pro and Max, ota v1). */
    private readonly opts: { offsets?: boolean } = {},
  ) {
    this.sliceBytes = opts.offsets ? FW_SLICE_DATA_WITH_OFFSET : FW_SLICE_BYTES
  }

  get isDone(): boolean {
    return this.done
  }

  /**
   * Push as much as the credit window allows. Called on accept and again on every `fw.progress`.
   *
   * ⚠️ RE-ENTRANT BY DESIGN, AND BOTH GUARDS BELOW ARE LOAD-BEARING. This loop parks inside the write, and
   * the ack that wakes the credit arrives DURING that park — `fw.progress` is dispatched from the read
   * loop and calls straight back in here. So a second pump() running while the first is mid-slice is the
   * normal case, not a pathological one.
   *
   * Measured on hardware 2026-08-24, and it is worth stating exactly because the symptom hid the cause:
   * one slice of a 3,091,648-byte image went out TWICE and the next never went out at all. The dial wrote
   * both, 8192 bytes each, so its byte counter reported a perfect 3091648/3091648 while the image in flash
   * had slice 130 sitting where slice 131 belonged. It failed at esp_ota_end with a checksum error, which
   * reads as a corrupt download rather than as a bug on this side. Reading the slot back and diffing it
   * against the published image is what named it.
   *
   *   · `offset` ADVANCES BEFORE THE AWAIT. Reserving the range first is what makes a concurrent entry
   *     pick up the NEXT slice instead of resending the one already on the wire.
   *   · `pumping` keeps the second caller out entirely. This side has no equivalent of the firmware's
   *     tx lock, so two loops on one port would interleave the halves of two frames. The running loop
   *     re-reads `acked` every iteration, so the credit the second caller brought is not lost by turning
   *     it away.
   */
  async pump(): Promise<void> {
    if (this.pumping) return
    this.pumping = true
    try {
      while (!this.done && this.offset < this.image.length && this.offset - this.acked < FW_WINDOW_BYTES) {
        const start = this.offset
        const end = Math.min(start + this.sliceBytes, this.image.length)
        const data = this.image.subarray(start, end)
        this.offset = end
        // A rewind during the write below just moves `offset`; this loop picks it up on its next turn.
        if (this.opts.offsets) {
          const head = Buffer.alloc(4)
          head.writeUInt32LE(start)
          await this.sendSlice(Buffer.concat([head, data]))
        } else {
          await this.sendSlice(data)
        }
      }
    } finally {
      this.pumping = false
    }
  }

  /** The dial acknowledged `written` bytes in flash. That ack IS the credit. */
  async onProgress(written: number): Promise<void> {
    this.acked = written
    await this.pump()
  }

  /**
   * The device dropped a slice and wants the stream again from `written`. Stale asks (beyond what was sent,
   * or behind what is already acked) are ignored. Re-entrancy as in pump(): a running loop is not
   * duplicated, it reads the rewound offset after its current write.
   */
  async onResend(written: number): Promise<void> {
    if (this.done || written >= this.offset || written < this.acked) return
    if (++this.resends > FW_MAX_RESENDS) {
      this.finish('too many resends')
      return
    }
    this.offset = written
    this.acked = written
    await this.pump()
  }

  finish(reason: string): void {
    if (this.done) return
    this.done = true
    this.log(`cable: firmware ${this.version} ${reason} (${this.acked}/${this.image.length} B)`)
  }
}
