/**
 * Enforces a route's stream profile on the bytes a browser viewer sends to Xvnc, on the agent's machine, so the
 * client never decides it (spec § "Stream profiles by route"). The first spike measured that the frame cap cuts
 * bytes far more than quality does, so update requests are paced and the quality and compression levels in
 * SetEncodings are the profile's.
 *
 * Client messages have no length prefix: each one's length comes from its type, so an unknown type closes the
 * stream rather than guessing. Lengths are from RFC 6143 § 7.5 and the community extensions in rfbproto
 * (github.com/rfbproto/rfbproto), checked against what noVNC 1.7.0's `RFB.messages` writes.
 */
import { LETTERS } from '../../../assets/browser/keymap.mjs'
import { TEXT_MS } from './toolServers.js'

/** What the service did with a viewer's text: inserted it, left it to be sent as keys, or cannot tell (it may have gone
 *  in, so it is never sent as keys). */
export type TextOutcome = 'typed' | 'refused' | 'unknown'

/** Where a text goes, as the person's own input tells it: the screen point of their last press, whether a Tab
 *  moved the focus since (the tool server then inserts only into a field), whether Chrome's find box is open (a
 *  press where it stands is in the box, not the page), and the press before the last (one in Chrome's bars may have
 *  opened a menu or bubble over the page, which the last press was in). */
export interface TextAt { x: number; y: number; tabbed: boolean; findOpen?: true; previous?: { x: number; y: number } }

export interface StreamProfile {
  quality: number
  compression: number
  fps: number
}

/**
 * Xvnc drops a clipboard message longer than its MaxCutText (256 KiB by default, and the entrypoint does not change
 * it), and every other client message is shorter (SetEncodings at most 4 + 4 * 65535), so nothing longer is worth
 * buffering.
 */
const MAX_MESSAGE = 8 + 256 * 1024

/**
 * The viewer's committed input-method text (#6424), one message of a private type: u8 type, u8 padding, u16 length,
 * then that many bytes of UTF-8. Xvnc puts a keysym it lacks on a spare keycode and reuses the oldest once none is
 * left, and Chrome reads a reused keycode by its old symbol. ASCII and the keymap's letters (keymap.mjs, loaded into
 * Xvnc before Chrome starts) are on keycodes Xvnc never reuses, so they go as keys wherever the focus is. Any other
 * text (Chinese, Japanese, Korean, emoji, other scripts) goes to the tool server, which inserts it when the person's
 * input says the focus is in the page, else it is sent as keys: Chinese, Japanese, Korean and emoji go to the page,
 * not to a window of the browser's own over it. No client message in rfbproto's registry uses 200
 * (github.com/rfbproto/rfbproto, "Client to Server Messages"). It never reaches Xvnc, which would close on a type it
 * does not know.
 */
const TEXT = 200
/** What goes as keys at once: printable ASCII and the keymap's letters. */
const AS_KEYS = new Set([...Array.from({ length: 0x5f }, (_, n) => String.fromCharCode(0x20 + n)), ...LETTERS.flat()])
const TEXT_MAX = 4096
/** How long a text waits for the service's word, and what may wait behind it meanwhile. Past any of them the text is
 *  given up: the service is told to drop it, and what waits goes with its answer, after which no insert of the text
 *  can start (toolServers.ts); the text does not go as keys. Past a bound again before that answer, the stream
 *  closes. The wait runs past the service's own, so its word, a refusal at its edge included, arrives inside it. */
const TEXT_WAIT_MS = TEXT_MS + 500
const HELD_MESSAGES_MAX = 256
const HELD_BYTES_MAX = 64 * 1024

/** Modifier keysyms as Chrome reads them: Meta is Alt to X. */
const MODIFIERS = new Map([
  [0xffe1, 'shift'], [0xffe2, 'shift'], [0xffe3, 'ctrl'], [0xffe4, 'ctrl'],
  [0xffe7, 'alt'], [0xffe8, 'alt'], [0xffe9, 'alt'], [0xffea, 'alt'],
])
/** The keys that open Chrome's find box, or keep it open, with the focus in it: Escape then closes it. Escape after a
 *  press may be the page's, which does not close it; a key to another tab takes it from view. Limit: after a find
 *  closed by hand, Chinese, Japanese, Korean and emoji in the top of a page wait for a tab key. A menu or bubble of the
 *  browser's own opened by a key, or reached in two clicks, does not count as leaving the page. */
const FINDS = new Set(['ctrl+f', 'f3', 'shift+f3', 'ctrl+g', 'ctrl+shift+g'])
const TAB_SWITCHES = new Set(['ctrl+tab', 'ctrl+shift+tab', 'ctrl+page_up', 'ctrl+page_down', ...'123456789'.split('').map(n => `ctrl+${n}`)])
/** Keys named in LEAVES_PAGE other than letters, digits and F-keys; Shift+Tab is ISO_Left_Tab. */
const KEY_NAMES = new Map([
  [0xff09, 'tab'], [0xfe20, 'tab'], [0xff1b, 'escape'], [0xff55, 'page_up'], [0xff56, 'page_down'], [0xffff, 'delete'],
  [0xff61, 'print'], [0x1008ff1b, 'search'],
])
/**
 * Chrome's keys (Linux, chrome/browser/ui/accelerator_table.cc) that take the focus out of the page: into its
 * address bar, find box, menus, a bubble, a dialog or DevTools, or into another tab or window, whose own focus may be
 * on Chrome's bar. After one, a text goes as keys into whatever has the focus, until the person presses in the page.
 * Its Close and New keys (VKEY_CLOSE, VKEY_NEW) are not here: on X11 Chrome maps XF86Close and XF86New to no key
 * (ui/events/keycodes/keyboard_code_conversion_x.cc), which is why keymap.mjs may put letters on them.
 */
const LEAVES_PAGE = new Set([
  'ctrl+l', 'alt+d', 'f6', 'shift+f6', 'ctrl+k', 'ctrl+e', 'ctrl+f', 'f3', 'shift+f3', 'ctrl+g', 'ctrl+shift+g',
  'alt+f', 'alt+e', 'f10', 'alt+shift+t', 'f12', 'ctrl+shift+i', 'ctrl+shift+j', 'ctrl+shift+c', 'f1', 'shift+escape',
  'ctrl+d', 'ctrl+p', 'ctrl+s', 'ctrl+o', 'ctrl+h', 'ctrl+j', 'ctrl+shift+a', 'ctrl+shift+b', 'ctrl+shift+o',
  'ctrl+shift+delete', 'ctrl+t', 'ctrl+n', 'ctrl+shift+n', 'ctrl+shift+t', 'ctrl+w', 'ctrl+shift+w', 'ctrl+tab',
  'ctrl+shift+tab', 'ctrl+page_up', 'ctrl+page_down', ...'123456789'.split('').flatMap(n => [`ctrl+${n}`, `alt+${n}`]),
  'ctrl+u', 'ctrl+f4', 'alt+f4', 'f7', 'ctrl+f7', 'print', 'search', 'ctrl+shift+d', 'ctrl+shift+p',
  'ctrl+shift+m', 'alt+shift+a', 'alt+shift+b', 'alt+shift+d', 'alt+shift+i', 'alt+shift+n', 'alt+shift+r',
  'alt+shift+c', 'alt+shift+p', 'alt+shift+x', 'alt+shift+z', 'alt+shift+w',
])

/** A key as LEAVES_PAGE names it: the held modifiers, then the key. */
function chord(held: Set<number>, sym: number): string {
  const on = new Set([...held].map(down => MODIFIERS.get(down)))
  const letter = (sym >= 0x41 && sym <= 0x5a) || (sym >= 0x61 && sym <= 0x7a)
  const name = letter ? String.fromCharCode(sym | 0x20)
    : sym >= 0x30 && sym <= 0x39 ? String.fromCharCode(sym)
    : sym >= 0xffb0 && sym <= 0xffb9 ? String.fromCharCode(sym - 0xffb0 + 0x30) // the keypad's digits
    : sym >= 0xffbe && sym <= 0xffe0 ? `f${sym - 0xffbd}`
    : KEY_NAMES.get(sym) ?? ''
  return [...['ctrl', 'alt', 'shift'].filter(modifier => on.has(modifier)), name].join('+')
}

/**
 * Ctrl or Alt with a key Chrome may read by its place: it reads ASCII and X's function keys (0xff00 to 0xffff) by their
 * keysym, and any other through its layout tables and the key's place (keyboard_code_conversion_x.cc,
 * KeyboardCodeFromXKeyEvent), so on a Russian layout Ctrl+д is Ctrl+L. LEAVES_PAGE cannot name such a key.
 */
function byPlace(held: Set<number>, sym: number): boolean {
  return sym > 0x7e && (sym < 0xff00 || sym > 0xffff) && !KEY_NAMES.has(sym)
    && [...held].some(down => MODIFIERS.get(down) === 'ctrl' || MODIFIERS.get(down) === 'alt')
}

const QUALITY_0 = -32 // pseudo-encodings -32 to -23, RFC 6143 § 7.8 (JPEG quality level)
const COMPRESSION_0 = -256 // pseudo-encodings -256 to -247 (compression level)

/**
 * The encodings a client may not choose. The quality and compression levels are the profile's; TigerVNC's fine
 * quality (-512 to -412) and subsampling (-768 to -763) would override the quality level. Continuous updates (-313)
 * make Xvnc send frames without requests, which bypasses the frame cap; noVNC turns them on whenever Xvnc offers.
 * Extended mouse buttons (-316) make noVNC's PointerEvent 7 bytes instead of 6 once Xvnc confirms them, which only
 * the server's bytes would tell.
 */
function profileOwned(encoding: number): boolean {
  return (encoding >= QUALITY_0 && encoding <= QUALITY_0 + 9)
    || (encoding >= COMPRESSION_0 && encoding <= COMPRESSION_0 + 9)
    || (encoding >= -512 && encoding <= -412)
    || (encoding >= -768 && encoding <= -763)
    || encoding === -313
    || encoding === -316
}

/**
 * The whole length of the client message at the start of `b`, -1 when more bytes are needed to tell, or undefined
 * for a type this does not know.
 */
function messageLength(b: Uint8Array): number | undefined {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  switch (b[0]) {
    case 0: return 20 // SetPixelFormat, RFC 6143 § 7.5.1
    case 2: return b.length < 4 ? -1 : 4 + 4 * view.getUint16(2) // SetEncodings, § 7.5.2
    case 3: return 10 // FramebufferUpdateRequest, § 7.5.3
    case 4: return 8 // KeyEvent, § 7.5.4
    case 5: return 6 // PointerEvent, § 7.5.5 (the 7-byte extended form is never confirmed: see profileOwned)
    // ClientCutText, § 7.5.6; a negative length is rfbproto's extended clipboard, whose payload is -length bytes.
    case 6: return b.length < 8 ? -1 : 8 + Math.abs(view.getInt32(4))
    case 248: return b.length < 9 ? -1 : 9 + b[8] // rfbproto ClientFence: 8 header bytes, a length byte, payload
    case TEXT: return b.length < 4 ? -1 : 4 + view.getUint16(2)
    case 250: return 4 // rfbproto xvp
    case 251: return b.length < 8 ? -1 : 8 + 16 * b[6] // rfbproto SetDesktopSize: 8 header bytes, 16 per screen
    // rfbproto QEMU client message: sub-type 0 is the 12-byte QEMU Extended Key Event, the only one noVNC sends.
    case 255: return b.length < 2 ? -1 : b[1] === 0 ? 12 : undefined
    // EnableContinuousUpdates (150) is left out on purpose: SetEncodings never offers it, and it bypasses the cap.
    default: return undefined
  }
}

/** The X keysym of a code point, as the viewer's keys would send it: Latin-1 as itself, any other 0x01000000 above
 *  it. A text holds no control character. */
function keysym(codePoint: number): number {
  return (codePoint >= 0x20 && codePoint <= 0x7e) || (codePoint >= 0xa0 && codePoint <= 0xff) ? codePoint : 0x01000000 + codePoint
}

function keyEvent(down: boolean, sym: number): Uint8Array {
  const message = new Uint8Array(8)
  message[0] = 4
  message[1] = down ? 1 : 0
  new DataView(message.buffer).setUint32(4, sym)
  return message
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b
  const joined = new Uint8Array(a.length + b.length)
  joined.set(a)
  joined.set(b, a.length)
  return joined
}

/** A text waiting for the service's word; `given` aborts when it is given up on, and the wait goes on to the answer. */
interface Waiting { text: string; held: Uint8Array[]; heldBytes: number; given: AbortController }

export class RfbShaper {
  private profile: StreamProfile
  private readonly now: () => number
  private readonly schedule: (ms: number, fn: () => void) => void
  private output: (bytes: Uint8Array) => void = () => {}
  private close: (reason: 'closed', violation: string) => void = () => {}
  private pending: Uint8Array = new Uint8Array(0)
  /** Client bytes of the handshake still to pass, once the version tells how many there are. */
  private handshake: number | undefined
  private closed = false
  private lastRequestAt: number | undefined
  private heldRequest: Uint8Array | undefined
  /** The encodings of the last SetEncodings the viewer sent, less those the profile owns. */
  private encodings: number[] | undefined
  private typeText: (text: string, at: TextAt, given: AbortSignal) => Promise<TextOutcome> = () => Promise.resolve('refused')
  /** The text waiting for the service's word, and the messages that came after it, in order. */
  private waiting: Waiting | undefined
  /** Where the person's typing goes, while it may be the page; the pointer's buttons and the modifiers held. */
  private at: TextAt | undefined
  /** The last press, kept through keys that leave the page. */
  private pressed: { x: number; y: number } | undefined
  private buttons = 0
  private readonly held = new Set<number>()
  /** Alt is down with no other key since: let go so, it is Chrome's menu key (IDC_FOCUS_MENU_BAR). */
  private altAlone = false
  private findOpen = false
  /** A press came since the find key that opened the find box: the focus may have left it. */
  private pressedSinceFind = false

  constructor(
    profile: StreamProfile,
    now: () => number = () => performance.now(),
    schedule: (ms: number, fn: () => void) => void = (ms, fn) => { setTimeout(fn, ms) },
  ) {
    this.profile = profile
    this.now = now
    this.schedule = schedule
  }

  onOutput(fn: (bytes: Uint8Array) => void): void {
    this.output = fn
  }

  /** The stream must end: `violation` is one of this shaper's fixed sentences, naming the message by its type and
   *  length, never its content, so the caller's log line says it as it is. */
  onClose(fn: (reason: 'closed', violation: string) => void): void {
    this.close = fn
  }

  /** Who inserts a viewer's text; until told, every text goes as keys. `given` aborts if the wait ends unanswered. */
  onText(fn: (text: string, at: TextAt, given: AbortSignal) => Promise<TextOutcome>): void {
    this.typeText = fn
  }

  setProfile(profile: StreamProfile): void {
    this.profile = profile
    // The route is known only after the viewer's SetEncodings has passed, and noVNC sends it again only when its own
    // settings change, so the new levels go to Xvnc now. Between pushes the output sits at a message boundary.
    if (this.encodings) this.output(this.setEncodings(this.encodings))
  }

  push(bytes: Uint8Array): void {
    if (this.closed) return
    this.pending = concat(this.pending, bytes)
    let at = 0
    if (this.handshake === undefined) {
      if (this.pending.length < 12) return
      // ProtocolVersion (12 bytes), then with 3.7 and 3.8 the security type, then ClientInit. Xvnc offers only
      // security type None, which has no client bytes of its own; 3.3 has the server choose it, so no type byte.
      const minor = Number(new TextDecoder().decode(this.pending.subarray(8, 11)))
      this.handshake = minor >= 7 ? 14 : 13
    }
    if (this.handshake > 0) {
      const passing = Math.min(this.handshake, this.pending.length)
      this.handshake -= passing
      this.output(this.pending.subarray(0, passing))
      at = passing
    }
    while (at < this.pending.length) {
      const rest = this.pending.subarray(at)
      const length = messageLength(rest)
      if (length === undefined) {
        const type = rest[0] === 255 ? `255.${rest[1]}` : String(rest[0])
        return this.shut(`unknown RFB client message type ${type}`)
      }
      // Neither the text nor its length is said: a length tells how much someone typed.
      if (rest[0] === TEXT && (length === 4 || length > 4 + TEXT_MAX)) return this.shut('RFB text message out of bounds')
      if (length > MAX_MESSAGE) return this.shut(`RFB client message type ${rest[0]} is ${length} bytes`)
      if (length < 0 || rest.length < length) break
      this.handle(rest.subarray(0, length))
      if (this.closed) return
      at += length
    }
    this.pending = this.pending.slice(at)
  }

  private handle(message: Uint8Array): void {
    if (this.waiting) return this.hold(message)
    if (message[0] === TEXT) return this.text(message)
    if (message[0] === 2) {
      const view = new DataView(message.buffer, message.byteOffset, message.byteLength)
      const encodings: number[] = []
      for (let i = 4; i < message.length; i += 4) {
        const encoding = view.getInt32(i)
        if (!profileOwned(encoding)) encodings.push(encoding)
      }
      this.encodings = encodings
      return this.output(this.setEncodings(encodings))
    }
    if (message[0] === 3) return this.request(message)
    this.follow(message)
    this.output(message)
  }

  /**
   * Follows where the person's typing goes, by their own presses and keys: Chrome's word (document.hasFocus(),
   * visibilityState) is no use, since Playwright's focus emulation makes every tab it attached to say focused and seen.
   */
  private follow(message: Uint8Array): void {
    const view = new DataView(message.buffer, message.byteOffset, message.byteLength)
    if (message[0] === 5) {
      // The left, middle or right button pressed; the wheel's buttons (4 to 7) move no focus.
      if (message[1] & 7 && !(this.buttons & 7)) {
        const previous = this.pressed
        this.pressed = { x: view.getUint16(2), y: view.getUint16(4) }
        this.at = { ...this.pressed, tabbed: false, ...(previous && { previous }) }
        this.altAlone = false
        this.pressedSinceFind = true
      }
      this.buttons = message[1]
      return
    }
    // A KeyEvent or a QEMU Extended Key Event: the keysym at byte 4 of both.
    if (message[0] !== 4 && message[0] !== 255) return
    const down = message[0] === 4 ? message[1] !== 0 : view.getUint16(2) !== 0
    const sym = view.getUint32(4)
    const alt = MODIFIERS.get(sym) === 'alt'
    // A held key repeats its press: Alt repeating is still alone.
    if (down) this.altAlone = alt && [...this.held].every(other => other === sym)
    else if (alt && this.altAlone) {
      this.at = undefined
      this.pressedSinceFind = true
    }
    if (MODIFIERS.has(sym)) {
      if (down) this.held.add(sym)
      else this.held.delete(sym)
      return
    }
    if (!down) return
    // Enter and Escape end what a press in Chrome's bars opened (the address bar, a menu, a bubble).
    if (sym === 0xff0d || sym === 0xff8d || sym === 0xff1b) this.pressed = undefined
    const name = chord(this.held, sym)
    const leaves = LEAVES_PAGE.has(name) || byPlace(this.held, sym)
    const tab = KEY_NAMES.get(sym) === 'tab'
    if (FINDS.has(name)) {
      this.findOpen = true
      this.pressedSinceFind = false
    } else {
      if (TAB_SWITCHES.has(name) || (name === 'escape' && !this.pressedSinceFind)) this.findOpen = false
      // The focus left the find box: a later Escape is not the box's.
      if (leaves || tab) this.pressedSinceFind = true
    }
    if (this.at) {
      if (leaves) this.at = undefined
      else if (tab) this.at.tabbed = true
    }
  }

  /** Hands the text on and holds what follows until it is typed, or sent as keys. */
  private text(message: Uint8Array): void {
    let text: string
    try {
      // A byte order mark is text the viewer committed, not a mark to drop.
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(message.subarray(4))
    } catch {
      return this.shut('RFB text message is not UTF-8')
    }
    // The viewer sends Enter, Tab and BackSpace as keys around a text (#6424); a control inside one is no commit.
    if (/[\u0000-\u001f\u007f]/.test(text)) return this.shut('RFB text message holds a control character')
    // ASCII and the keymap's letters arrive whole as keys wherever the focus is; any text does with no press since the
    // focus may have left the page, into whatever has it. Some input methods commit a letter and its marks apart: NFC
    // decides, and an insert takes the text as committed.
    if (!this.at || [...text.normalize('NFC')].every(char => AS_KEYS.has(char))) return this.keys(text)
    const waiting: Waiting = { text, held: [], heldBytes: 0, given: new AbortController() }
    this.waiting = waiting
    // Only the service's answer ends the wait: one that comes after the stream ended does nothing.
    const done = (outcome: TextOutcome) => { if (this.waiting === waiting) this.release(outcome) }
    this.schedule(TEXT_WAIT_MS, () => { if (this.waiting === waiting) waiting.given.abort() })
    let asked: Promise<TextOutcome>
    try {
      asked = this.typeText(text, this.findOpen ? { ...this.at, findOpen: true } : { ...this.at }, waiting.given.signal)
    } catch {
      // It threw before asking anyone.
      return done('refused')
    }
    asked.then(done, () => done('unknown'))
  }

  /** A press and release per code point, in NFC: the keymap holds precomposed letters. */
  private keys(text: string): void {
    for (const char of text.normalize('NFC')) {
      const sym = keysym(char.codePointAt(0)!)
      this.output(keyEvent(true, sym))
      this.output(keyEvent(false, sym))
    }
  }

  private hold(message: Uint8Array): void {
    const waiting = this.waiting!
    // A copy: a held message outlives the push whose bytes it is a view of.
    waiting.held.push(message.slice())
    waiting.heldBytes += message.length
    if (waiting.held.length <= HELD_MESSAGES_MAX && waiting.heldBytes <= HELD_BYTES_MAX) return
    if (waiting.given.signal.aborted) return this.shut('RFB input held past its bound while a text is given up')
    waiting.given.abort()
  }

  /** Ends the wait: a refused text goes as keys, then what was held, in order. A held text starts a wait of its own,
   *  and what came after it stays held behind it. Only the wait's own answer calls it while the wait is the shaper's,
   *  and dispose() drops the wait as it closes: an ended stream never gets here. */
  private release(outcome: TextOutcome): void {
    const { text, held } = this.waiting!
    this.waiting = undefined
    if (outcome === 'refused') this.keys(text)
    for (let next = held.shift(); next && !this.closed; next = held.shift()) {
      this.handle(next)
      // handle() may have started another wait: TypeScript cannot see it.
      const again = this.waiting as Waiting | undefined
      if (again) {
        again.held.push(...held)
        again.heldBytes += held.reduce((sum, rest) => sum + rest.length, 0)
        return
      }
    }
  }

  private setEncodings(encodings: number[]): Uint8Array {
    const all = [...encodings, QUALITY_0 + this.profile.quality, COMPRESSION_0 + this.profile.compression]
    const message = new Uint8Array(4 + 4 * all.length)
    const view = new DataView(message.buffer)
    message[0] = 2
    view.setUint16(2, all.length)
    all.forEach((encoding, i) => { view.setInt32(4 + 4 * i, encoding) })
    return message
  }

  /** Holds a FramebufferUpdateRequest until one frame interval has passed since the last one let through. */
  private request(message: Uint8Array): void {
    if (this.heldRequest) {
      // A held full refresh stays full: the newer incremental request would leave the viewer without it.
      const full = this.heldRequest[1] === 0
      this.heldRequest = message.slice()
      if (full) this.heldRequest[1] = 0
      return
    }
    const now = this.now()
    const interval = 1000 / this.profile.fps
    if (this.lastRequestAt === undefined || now - this.lastRequestAt >= interval) {
      this.lastRequestAt = now
      return this.output(message)
    }
    this.heldRequest = message.slice()
    this.schedule(this.lastRequestAt + interval - now, () => {
      const held = this.heldRequest
      this.heldRequest = undefined
      if (!held) return
      this.lastRequestAt = this.now()
      this.output(held)
    })
  }

  /** The stream ended: nothing it holds is sent, a text waiting is given up and dropped, and an answer after this
   *  does nothing. */
  dispose(): void {
    this.closed = true
    this.heldRequest = undefined
    this.encodings = undefined
    this.waiting?.given.abort()
    this.waiting = undefined
    this.pending = new Uint8Array(0)
  }

  private shut(violation: string): void {
    this.dispose()
    this.close('closed', violation)
  }
}
