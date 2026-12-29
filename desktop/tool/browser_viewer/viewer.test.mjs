import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startViewer } from './viewer.js';
import { buildViewerHtml } from './build.mjs';

// noVNC's logging reads window.console when it loads; its Keyboard's modules
// probe the window and the document once, and listen for the window's blur.
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.MutationObserver = class { observe() {} disconnect() {} };

// Enough canvas for noVNC's real Display: it sizes and scales, nothing is drawn.
function canvas() {
  const context = { drawImage() {}, getImageData() { return {}; }, putImageData() {} };
  return Object.assign(new EventTarget(), { width: 0, height: 0, style: {}, getContext: () => context });
}
// noVNC measures the scroll bars once with two of these in the body.
const element = () => Object.assign(canvas(), { appendChild() {}, parentNode: { removeChild() {} }, offsetWidth: 0 });
globalThis.document = { createElement: element, documentElement: {}, body: { appendChild() {} } };
const { default: Websock } = await import('./node_modules/@novnc/novnc/core/websock.js');
const { default: Display } = await import('./node_modules/@novnc/novnc/core/display.js');
const { default: Keyboard } = await import('./node_modules/@novnc/novnc/core/input/keyboard.js');

// The Device setting's screen, which Xvnc sends at the handshake.
const SCREEN = { width: 1920, height: 1080 };

// A Mac with a mouse draws WebKit's legacy scroll bars, 17 px of the page
// (measured in a WKWebView). A layout keeps a bar while the canvas overflows
// the room the bars leave, so a canvas that fills the page exactly keeps the
// bars an earlier, larger canvas gave it; noVNC's _fixScrollbars lays out once
// with overflow hidden to drop them.
const BAR = 17;
function layout(div, canvas, page) {
  if (div.style.overflow === 'hidden') {
    div.bars = { h: false, v: false };
    return;
  }
  const width = parseFloat(canvas.style.width) || 0;
  const height = parseFloat(canvas.style.height) || 0;
  // A bar that comes or goes changes the other's room: laid out again.
  for (let round = 0; round < 3; round++) {
    const bars = {
      h: width > page.width - (div.bars.v ? BAR : 0),
      v: height > page.height - (div.bars.h ? BAR : 0),
    };
    if (bars.h === div.bars.h && bars.v === div.bars.v) return;
    div.bars = bars;
  }
}

const XK_Control_L = 0xffe3;

// Records what the page touches, so a test can prove it drew nothing.
function recorded(target, touches) {
  return new Proxy(target, {
    get(object, key) {
      touches.push(key);
      const value = Reflect.get(object, key);
      return typeof value === 'function' ? value.bind(object) : value;
    },
    set(object, key, value) {
      touches.push(key);
      return Reflect.set(object, key, value);
    },
  });
}

// A page with a fake host and a fake RFB that, like the real one, reads the
// channel through noVNC's own Websock and draws with noVNC's own Display.
function page({ mac, text, size = { width: 1200, height: 800 }, handshake = true }) {
  const win = new EventTarget();
  const doc = new EventTarget();
  const touches = [];
  // The page's size; a test resizes the page by changing it.
  const pageSize = { ...size };
  // Reading a size lays the page out, noVNC's screen included.
  const layoutAll = () => rfbs.forEach((rfb) => layout(rfb._screen, rfb._canvas, pageSize));
  const screen = recorded({
    getBoundingClientRect: () => {
      layoutAll();
      return { ...pageSize };
    },
  }, touches);
  doc.getElementById = (id) => (id === 'screen' ? screen : null);
  // A textarea as a webview has it: focus and blur, and a webview that ends a
  // composition when it loses focus (onBlur, set by a test). Every way a page
  // can select text in it is recorded: WebKitGTK puts a selection in the X
  // PRIMARY selection.
  const areas = [];
  doc.activeElement = null;
  doc.createElement = (tag) => {
    const element = Object.assign(new EventTarget(), {
      tagName: tag.toUpperCase(),
      value: '',
      style: {},
      attributes: {},
      onBlur: null,
      selected: [],
      select() { element.selected.push(['select']); },
      setSelectionRange(...range) { element.selected.push(['setSelectionRange', ...range]); },
      setRangeText(...range) { element.selected.push(['setRangeText', ...range]); },
      setAttribute(name, value) { element.attributes[name] = String(value); },
      focus() { doc.activeElement = element; },
      blur() {
        if (doc.activeElement !== element) return;
        doc.activeElement = null;
        if (element.onBlur) element.onBlur();
        element.dispatchEvent(new Event('blur'));
      },
    });
    for (const name of ['selectionStart', 'selectionEnd', 'selectionDirection']) {
      Object.defineProperty(element, name, { set(value) { element.selected.push([name, value]); } });
    }
    if (tag === 'textarea') areas.push(element);
    return element;
  };
  doc.body = { appendChild() {} };
  win.document = recorded(doc, touches);
  const posted = [];
  // Frames run when the test says, so it can tell what the page reports per frame.
  const frames = [];
  win.requestAnimationFrame = (callback) => frames.push(callback);
  const frame = () => frames.splice(0).forEach((callback) => callback());
  win.HarnessBrowser = { postMessage: (message) => posted.push(JSON.parse(message)) };
  const rfbs = [];
  class FakeRFB extends EventTarget {
    constructor(target, channel) {
      super();
      this.target = target;
      this.channel = channel;
      this.log = [];
      this._sock = new Websock();
      this._sock.attach(channel);
      this._sock.on('close', () => {
        this._keyboard.ungrab();
        this.dispatchEvent(new CustomEvent('disconnect', { detail: { clean: true } }));
      });
      // The div noVNC puts inside the target, with the canvas in it.
      this._screen = { style: { overflow: 'auto' }, bars: { h: false, v: false } };
      this._canvas = canvas();
      // noVNC's own Keyboard, on its canvas as in core/rfb.js, grabbed at the handshake.
      this.focusOnClick = true;
      this._keyboard = new Keyboard(this._canvas);
      this._keyboard.onkeyevent = (keysym, code, down) => this.sendKey(keysym, code, down);
      this._display = new Display(this._canvas);
      this.dragViewport = false;
      this._clipViewport = false;
      this._scaleViewport = false;
      rfbs.push(this);
    }
    // noVNC 1.7.0's clip and scale paths (core/rfb.js), with each read of the
    // page's size: noVNC measures the div it puts inside the target.
    get clipViewport() { return this._clipViewport; }
    set clipViewport(clip) {
      this._clipViewport = clip;
      this._updateClip();
    }
    get scaleViewport() { return this._scaleViewport; }
    set scaleViewport(scale) {
      this._scaleViewport = scale;
      if (scale && this._clipViewport) this._updateClip();
      this._updateScale();
      if (!scale && this._clipViewport) this._updateClip();
    }
    _screenSize() {
      layoutAll();
      return { w: pageSize.width, h: pageSize.height };
    }
    _fixScrollbars() {
      const orig = this._screen.style.overflow;
      this._screen.style.overflow = 'hidden';
      layoutAll();
      this._screen.style.overflow = orig;
    }
    // Reads the div's client size.
    _saveExpectedClientSize() {
      layoutAll();
    }
    _updateClip() {
      const current = this._display.clipViewport;
      const clip = this._clipViewport && !this._scaleViewport;
      if (current !== clip) this._display.clipViewport = clip;
      if (clip) {
        const size = this._screenSize();
        this._display.viewportChangeSize(size.w, size.h);
        this._fixScrollbars();
      }
      if (current !== clip) this._saveExpectedClientSize();
    }
    _updateScale() {
      if (!this._scaleViewport) {
        this._display.scale = 1.0;
      } else {
        const size = this._screenSize();
        this._display.autoscale(size.w, size.h);
      }
      this._fixScrollbars();
    }
    // The handshake's screen size (RFB._resize).
    serverInit() {
      this._keyboard.grab();
      this._display.resize(SCREEN.width, SCREEN.height);
      this._updateClip();
      this._updateScale();
      this._saveExpectedClientSize();
    }
    // What noVNC runs when the page resizes (RFB._handleResize).
    relayout() {
      this._updateClip();
      this._updateScale();
      this._saveExpectedClientSize();
    }
    sendKey(keysym, code, down) { this.log.push(['key', keysym, code, down]); }
    clipboardPasteFrom(text) { this.log.push(['paste', text]); }
    focus() { this._canvas.focused = true; }
  }
  startViewer(FakeRFB, win);
  touches.length = 0;
  const send = (message) => win.harnessBrowserReceive(message);
  send(text === undefined ? { t: 'config', mac } : { t: 'config', mac, text });
  send({ t: 'open' });
  const rfb = rfbs[0];
  const connect = () => {
    rfb.serverInit();
    rfb.dispatchEvent(new Event('connect'));
  };
  if (handshake) connect();
  return { win, doc, posted, rfb, rfbs, send, touches, frame, pageSize, connect, area: areas[0] };
}

// The scroll bars on noVNC's screen once the page draws.
function scrollbars(rfb, pageSize) {
  layout(rfb._screen, rfb._canvas, pageSize);
  return rfb._screen.bars;
}

// What the page shows of the screen: the rectangle at the top left and its scale.
function shown(rfb) {
  const display = rfb._display;
  return {
    clip: rfb.clipViewport,
    scaleViewport: rfb.scaleViewport,
    drag: rfb.dragViewport,
    x: display.absX(0),
    y: display.absY(0),
    width: display._viewportLoc.w,
    height: display._viewportLoc.h,
    scale: display.scale,
  };
}

function key(type, props) {
  const event = Object.assign(new Event(type, { cancelable: true }), {
    key: '', code: '', keyCode: 0, location: 0, isComposing: false,
    metaKey: false, ctrlKey: false, altKey: false, repeat: false, stopped: false,
    getModifierState: () => false,
  }, props);
  const stop = event.stopImmediatePropagation.bind(event);
  event.stopImmediatePropagation = () => {
    event.stopped = true;
    stop();
  };
  return event;
}

const ctrlV = [
  ['key', XK_Control_L, 'ControlLeft', true],
  ['key', 0x76, 'KeyV', true],
  ['key', 0x76, 'KeyV', false],
  ['key', XK_Control_L, 'ControlLeft', false],
];

test("the channel has every property noVNC's Websock checks, including protocol", () => {
  const source = readFileSync(new URL('./node_modules/@novnc/novnc/core/websock.js', import.meta.url), 'utf8');
  const checked = [.../const rawChannelProps = \[([^\]]*)\]/.exec(source)[1].matchAll(/"(\w+)"/g)].map((m) => m[1]);
  assert.ok(checked.includes('protocol'));
  const { rfb, posted } = page({ mac: false });
  for (const prop of [...checked, 'onclose']) assert.ok(prop in rfb.channel, prop);
  assert.equal(rfb.channel.readyState, 'open');
  assert.deepEqual(posted, [{ t: 'ready' }, { t: 'state', connected: true }]);
});

test('bytes pass both ways', () => {
  const { rfb, posted, send } = page({ mac: false });
  send({ t: 'data', b64: Buffer.from([0, 1, 254, 255]).toString('base64') });
  assert.deepEqual([...rfb._sock.rQshiftBytes(4)], [0, 1, 254, 255]);
  const big = Uint8Array.from({ length: 100000 }, (_, i) => i % 251);
  rfb._sock.sQpushBytes(big);
  rfb._sock.flush();
  const sent = Buffer.concat(posted.filter((m) => m.t === 'data').map((m) => Buffer.from(m.b64, 'base64')));
  assert.deepEqual(new Uint8Array(sent), big);
});

test('bytes are reported consumed only once noVNC has read them, at most once a frame', () => {
  const { rfb, posted, send, frame } = page({ mac: false });
  const consumed = () => posted.filter((m) => m.t === 'consumed').map((m) => m.bytes);
  send({ t: 'data', b64: Buffer.alloc(10).toString('base64') });
  send({ t: 'data', b64: Buffer.alloc(6).toString('base64') });
  frame();
  // Nothing read yet: noVNC still holds all 16 bytes, as it does while it draws.
  assert.deepEqual(consumed(), []);
  rfb._sock.rQshiftBytes(12);
  frame();
  assert.deepEqual(consumed(), [12]);
  rfb._sock.rQshiftBytes(4);
  frame();
  assert.deepEqual(consumed(), [12, 4]);
  // All read: no frame is asked for until more bytes come.
  frame();
  assert.deepEqual(consumed(), [12, 4]);
});

test('cmd+letter is sent as ctrl+letter on mac, and cmd never reaches the remote', () => {
  const { win, rfb } = page({ mac: true });
  const events = [
    key('keydown', { key: 'Meta', code: 'MetaLeft', metaKey: true }),
    key('keydown', { key: 'c', code: 'KeyC', metaKey: true }),
    key('keyup', { key: 'c', code: 'KeyC', metaKey: true }),
    key('keyup', { key: 'Meta', code: 'MetaLeft' }),
  ];
  for (const event of events) win.dispatchEvent(event);
  assert.deepEqual(events.map((e) => e.stopped), [true, true, true, true]);
  assert.equal(events[1].defaultPrevented, true);
  assert.deepEqual(rfb.log, [
    ['key', XK_Control_L, 'ControlLeft', true],
    ['key', 0x63, 'KeyC', true],
    ['key', 0x63, 'KeyC', false],
    ['key', XK_Control_L, 'ControlLeft', false],
  ]);
});

test('ctrl+v on windows and linux becomes a paste', () => {
  const { win, doc, rfb } = page({ mac: false });
  const down = key('keydown', { key: 'v', code: 'KeyV', ctrlKey: true });
  const up = key('keyup', { key: 'v', code: 'KeyV', ctrlKey: true });
  win.dispatchEvent(down);
  // Not prevented: the webview turns it into the paste event below.
  assert.equal(down.stopped, true);
  assert.equal(down.defaultPrevented, false);
  const paste = Object.assign(new Event('paste', { cancelable: true }), {
    clipboardData: { getData: (type) => (type === 'text/plain' ? 'héllo' : '') },
  });
  doc.dispatchEvent(paste);
  win.dispatchEvent(up);
  assert.equal(up.stopped, true);
  assert.equal(paste.defaultPrevented, true);
  assert.deepEqual(rfb.log, [['paste', 'héllo'], ...ctrlV]);

  // On a Mac, Ctrl+V stays the remote's own key.
  const mac = page({ mac: true });
  const macDown = key('keydown', { key: 'v', code: 'KeyV', ctrlKey: true });
  mac.win.dispatchEvent(macDown);
  assert.equal(macDown.stopped, false);
});

test('paste sets the clipboard, then sends Ctrl+V', () => {
  const { rfb, send } = page({ mac: true });
  send({ t: 'paste', text: 'Xin chào 👋' });
  assert.deepEqual(rfb.log, [['paste', 'Xin chào 👋'], ...ctrlV]);
});

test("copy from the remote posts {t:'copy'}", () => {
  const { rfb, posted } = page({ mac: false });
  rfb.dispatchEvent(new CustomEvent('clipboard', { detail: { text: 'Xin chào 👋' } }));
  assert.deepEqual(posted.at(-1), { t: 'copy', text: 'Xin chào 👋' });
});

test('closed posts state and draws nothing of its own', () => {
  const { rfb, posted, send, touches } = page({ mac: false });
  send({ t: 'closed', reason: 'rate' });
  assert.equal(rfb.channel.readyState, 'closed');
  assert.deepEqual(posted.at(-1), { t: 'state', connected: false });
  assert.deepEqual(touches, []);
});

test('a close from noVNC reaches the host as a state', async () => {
  const { rfb, posted } = page({ mac: false });
  rfb._sock.close();
  await Promise.resolve();
  assert.equal(rfb.channel.readyState, 'closed');
  assert.deepEqual(posted.at(-1), { t: 'state', connected: false });
});

test('before any window message the screen is scaled to fit, as before', () => {
  const { rfb } = page({ mac: false });
  assert.deepEqual(shown(rfb), {
    clip: false, scaleViewport: true, drag: false, x: 0, y: 0, width: 1920, height: 1080, scale: 1200 / 1920,
  });
});

test('a window the size of the page is clipped to that rectangle at 0,0 at 1:1', () => {
  const { rfb, send } = page({ mac: false });
  send({ t: 'window', width: 1200, height: 800 });
  assert.deepEqual(shown(rfb), {
    clip: true, scaleViewport: false, drag: false, x: 0, y: 0, width: 1200, height: 800, scale: 1,
  });
  // A click lands where it is on Chrome's window.
  assert.equal(rfb._display.absX(700), 700);
  assert.equal(rfb._display.absY(500), 500);
});

test('a window within a pixel of a fractional page is still 1:1', () => {
  const { rfb, send } = page({ mac: false, size: { width: 1137.5, height: 843.25 } });
  send({ t: 'window', width: 1137, height: 843 });
  assert.equal(shown(rfb).width, 1137);
  assert.equal(shown(rfb).height, 843);
  assert.equal(shown(rfb).scale, 1);
});

test('a window larger or smaller than the page is that rectangle scaled to fit', () => {
  const small = page({ mac: false, size: { width: 800, height: 600 } });
  small.send({ t: 'window', width: 1024, height: 640 });
  assert.deepEqual(shown(small.rfb), {
    clip: true, scaleViewport: false, drag: false, x: 0, y: 0, width: 1024, height: 640, scale: 800 / 1024,
  });
  // A click maps back through the scale onto Chrome's window.
  assert.equal(small.rfb._display.absX(400), 512);

  const large = page({ mac: false, size: { width: 2400, height: 1500 } });
  large.send({ t: 'window', width: 1920, height: 1080 });
  assert.deepEqual(shown(large.rfb), {
    clip: true, scaleViewport: false, drag: false, x: 0, y: 0, width: 1920, height: 1080, scale: 2400 / 1920,
  });
});

test('the page resizing scales again without another message', () => {
  const { rfb, send, pageSize } = page({ mac: false });
  send({ t: 'window', width: 1200, height: 800 });
  pageSize.width = 1000;
  pageSize.height = 700;
  rfb.relayout();
  assert.deepEqual(shown(rfb), {
    clip: true, scaleViewport: false, drag: false, x: 0, y: 0, width: 1200, height: 800, scale: 1000 / 1200,
  });
  pageSize.width = 1200;
  pageSize.height = 800;
  rfb.relayout();
  assert.equal(shown(rfb).scale, 1);
});

test('a new connection keeps the last window', () => {
  const { rfbs, send } = page({ mac: false });
  send({ t: 'window', width: 1100, height: 700 });
  send({ t: 'window', width: 1200, height: 800 });
  send({ t: 'closed', reason: 'gone' });
  send({ t: 'open' });
  const next = rfbs[1];
  next.serverInit();
  assert.deepEqual(shown(next), {
    clip: true, scaleViewport: false, drag: false, x: 0, y: 0, width: 1200, height: 800, scale: 1,
  });
});

// A tile narrower than the window's floor: the panel asks the floor at the
// tile's shape, so the window scaled to fit fills the page both ways.
const NARROW = { width: 876, height: 800 };
const FLOOR = { width: 1024, height: Math.round((800 * 1024) / 876) };

test('a window fitted to a narrower page draws no scroll bars, before or after the handshake', () => {
  const after = page({ mac: false, size: NARROW });
  after.send({ t: 'window', ...FLOOR });
  assert.deepEqual(scrollbars(after.rfb, after.pageSize), { h: false, v: false });

  // A page shown again, or after a restart, is a new one: the machine can
  // answer the window before Xvnc has sent its screen.
  const before = page({ mac: false, size: NARROW, handshake: false });
  before.send({ t: 'window', ...FLOOR });
  before.connect();
  assert.equal(shown(before.rfb).scale, 876 / 1024);
  assert.deepEqual(scrollbars(before.rfb, before.pageSize), { h: false, v: false });
});

test("a page resized back to its window's shape draws no scroll bars", () => {
  const { rfb, send, pageSize } = page({ mac: false, size: NARROW });
  send({ t: 'window', ...FLOOR });
  pageSize.width = 900;
  rfb.relayout();
  pageSize.width = NARROW.width;
  rfb.relayout();
  assert.equal(shown(rfb).scale, 876 / 1024);
  assert.deepEqual(scrollbars(rfb, pageSize), { h: false, v: false });
});

// Text an input method commits goes to the remote by keysym with no scancode,
// so noVNC sends a plain KeyEvent that Xvnc maps whatever its layout.
const NO_SCANCODE = 'Unidentified';
const XK_BackSpace = 0xff08;
const typed = (...keysyms) => keysyms.flatMap((keysym) => [
  ['key', keysym, NO_SCANCODE, true],
  ['key', keysym, NO_SCANCODE, false],
]);

// The textarea the page types into; a page without one fails here.
function keyTarget(p) {
  assert.ok(p.area, 'the page has no textarea for keys');
  return p.area;
}

// A key as a webview delivers it: the window's capture listeners first, then
// the focused textarea, where noVNC's Keyboard listens.
function deliver(p, type, props) {
  const atWindow = key(type, props);
  p.win.dispatchEvent(atWindow);
  if (atWindow.stopped) return atWindow;
  const atArea = key(type, props);
  keyTarget(p).dispatchEvent(atArea);
  return atArea;
}
// The page's clock for the events below, in ms: only ever moved on, by later().
let clock = 0;
const later = (ms) => { clock += ms; };
const stamped = (event) => Object.defineProperty(event, 'timeStamp', { value: clock });
const compose = (p, type, data) => keyTarget(p).dispatchEvent(stamped(Object.assign(new Event(type), { data })));
// The webview changes the textarea, then says so.
function input(p, value, isComposing) {
  keyTarget(p).value = value;
  keyTarget(p).dispatchEvent(Object.assign(new Event('input'), { isComposing }));
}
// The textarea once the webview inserts text at its caret, after what it holds.
const appended = (p, text) => keyTarget(p).value + text;
const letterCode = (k) => (k === ' ' ? 'Space' : `Key${k.toUpperCase()}`);

test('keys go to a hidden textarea that nothing rewrites, focused at the handshake', () => {
  const p = page({ mac: true });
  const area = keyTarget(p);
  assert.equal(area.tagName, 'TEXTAREA');
  assert.deepEqual(
    ['spellcheck', 'autocorrect', 'autocapitalize', 'autocomplete'].map((name) => area.attributes[name]),
    ['false', 'off', 'off', 'off'],
  );
  assert.match(area.style.cssText, /pointer-events:\s*none/);
  assert.match(area.style.cssText, /opacity:\s*0/);
  assert.equal(p.doc.activeElement, area);
  // noVNC would take the focus back onto its canvas at every press.
  assert.equal(p.rfb.focusOnClick, false);
  assert.equal(p.rfb._canvas.focused, undefined);
});

test("a Telex composition sends 'việt nam' once, as keysyms, and no raw key", () => {
  const p = page({ mac: true });
  const shown = ['v', 'vi', 'vie', 'viê', 'viêt', 'việt', 'việt ', 'việt n', 'việt na', 'việt nam'];
  const events = [];
  [...'vieetj nam'].forEach((k, i) => {
    events.push(deliver(p, 'keydown', { key: k, code: letterCode(k), keyCode: 229, isComposing: i > 0 }));
    if (i === 0) compose(p, 'compositionstart', '');
    compose(p, 'compositionupdate', shown[i]);
    input(p, shown[i], true);
    events.push(deliver(p, 'keyup', { key: k, code: letterCode(k), keyCode: k.toUpperCase().charCodeAt(0), isComposing: true }));
  });
  compose(p, 'compositionend', 'việt nam');
  assert.deepEqual(p.rfb.log, typed(0x76, 0x69, 0x1001ec7, 0x74, 0x20, 0x6e, 0x61, 0x6d));
  // The webview kept every key for its input method.
  assert.deepEqual(events.map((e) => [e.stopped, e.defaultPrevented]), events.map(() => [true, false]));
});

test("a Japanese composition sends '日本' as two Unicode keysyms", () => {
  const p = page({ mac: false });
  compose(p, 'compositionstart', '');
  for (const [k, shown] of [['n', 'n'], ['i', 'に'], ['h', 'にh'], ['o', 'にほ'], ['n', 'にほn'], ['n', 'にほん']]) {
    deliver(p, 'keydown', { key: 'Process', code: letterCode(k), keyCode: 229, isComposing: true });
    compose(p, 'compositionupdate', shown);
    input(p, shown, true);
  }
  deliver(p, 'keydown', { key: 'Process', code: 'Space', keyCode: 229, isComposing: true });
  input(p, '日本', true);
  deliver(p, 'keydown', { key: 'Process', code: 'Enter', keyCode: 229, isComposing: true });
  compose(p, 'compositionend', '日本');
  assert.deepEqual(p.rfb.log, typed(0x10065e5, 0x100672c));
});

test('keys an input method claims never reach noVNC; every other key does', () => {
  const p = page({ mac: false });
  // Shift goes down to noVNC before the input method starts.
  deliver(p, 'keydown', { key: 'Shift', code: 'ShiftLeft', keyCode: 16, location: 1 });
  const claimed = [
    deliver(p, 'keydown', { key: 'Process', code: 'KeyA', keyCode: 229 }),
    deliver(p, 'keydown', { key: 'a', code: 'KeyA', keyCode: 65, isComposing: true }),
    deliver(p, 'keydown', { key: 'Unidentified', code: 'KeyB', keyCode: 229 }),
  ];
  const ups = [
    deliver(p, 'keyup', { key: 'a', code: 'KeyA', keyCode: 65 }),
    deliver(p, 'keyup', { key: 'b', code: 'KeyB', keyCode: 66 }),
  ];
  assert.deepEqual(claimed.map((e) => [e.stopped, e.defaultPrevented]), [[true, false], [true, false], [true, false]]);
  assert.deepEqual(ups.map((e) => e.stopped), [true, true]);
  // Its keyup still reaches noVNC, or Shift would stay down on the remote.
  deliver(p, 'keyup', { key: 'Shift', code: 'ShiftLeft', keyCode: 16, location: 1, isComposing: true });
  const plain = deliver(p, 'keydown', { key: 'a', code: 'KeyA', keyCode: 65 });
  deliver(p, 'keyup', { key: 'a', code: 'KeyA', keyCode: 65 });
  assert.equal(plain.defaultPrevented, true);
  assert.deepEqual(p.rfb.log, [
    ['key', 0xffe1, 'ShiftLeft', true],
    ['key', 0xffe1, 'ShiftLeft', false],
    ['key', 0x61, 'KeyA', true],
    ['key', 0x61, 'KeyA', false],
  ]);
});

test('a held key the input method claims mid-repeat still comes up on the remote', () => {
  const p = page({ mac: false });
  // Windows repeats a held Shift; noVNC sent the first press down.
  deliver(p, 'keydown', { key: 'Shift', code: 'ShiftLeft', keyCode: 16, location: 1 });
  compose(p, 'compositionstart', '');
  deliver(p, 'keydown', { key: 'Process', code: 'ShiftLeft', keyCode: 229, location: 1, isComposing: true, repeat: true });
  deliver(p, 'keyup', { key: 'Shift', code: 'ShiftLeft', keyCode: 16, location: 1, isComposing: true });
  assert.deepEqual(p.rfb.log, [['key', 0xffe1, 'ShiftLeft', true], ['key', 0xffe1, 'ShiftLeft', false]]);
});

test('an input method that rewrites the textarea sends the difference', () => {
  const p = page({ mac: false });
  const steps = [['v', 'v'], ['i', 'vi'], ['e', 'vie'], ['e', 'viê'], ['t', 'viêt'], ['j', 'việt']];
  for (const [k, value] of steps) {
    deliver(p, 'keydown', { key: 'Process', code: letterCode(k), keyCode: 229 });
    input(p, value, false);
  }
  assert.deepEqual(p.rfb.log, [
    ...typed(0x76), ...typed(0x69), ...typed(0x65),
    ...typed(XK_BackSpace), ...typed(0xea),
    ...typed(0x74),
    ...typed(XK_BackSpace, XK_BackSpace), ...typed(0x1001ec7, 0x74),
  ]);
  // A key noVNC sends empties the textarea: the next word starts fresh.
  deliver(p, 'keydown', { key: ' ', code: 'Space', keyCode: 32 });
  assert.equal(keyTarget(p).value, '');
  p.rfb.log.length = 0;
  deliver(p, 'keydown', { key: 'Process', code: 'KeyN', keyCode: 229 });
  input(p, 'n', false);
  assert.deepEqual(p.rfb.log, typed(0x6e));
});

test('composed text goes once whichever order the webview fires compositionend and input', () => {
  // Chromium: the input, still composing, then compositionend.
  const chromium = page({ mac: false });
  compose(chromium, 'compositionstart', '');
  input(chromium, '日本', true);
  compose(chromium, 'compositionend', '日本');
  assert.deepEqual(chromium.rfb.log, typed(0x10065e5, 0x100672c));

  // WebKit: compositionend, then an input that is no longer composing.
  const webkit = page({ mac: true });
  compose(webkit, 'compositionstart', '');
  input(webkit, '日', true);
  compose(webkit, 'compositionend', '日本');
  input(webkit, '日本', false);
  assert.deepEqual(webkit.rfb.log, typed(0x10065e5, 0x100672c));

  // WebKit removing the composition and inserting its text, two inputs.
  const twice = page({ mac: true });
  compose(twice, 'compositionstart', '');
  input(twice, '日', true);
  compose(twice, 'compositionend', '日本');
  input(twice, '', false);
  input(twice, '日本', false);
  assert.deepEqual(twice.rfb.log, typed(0x10065e5, 0x100672c));

  // WebKit naming those inputs, in either order around compositionend.
  const after = page({ mac: true });
  compose(after, 'compositionstart', '');
  input(after, '日', true);
  compose(after, 'compositionend', '日本');
  keyTarget(after).value = '';
  keyTarget(after).dispatchEvent(Object.assign(new Event('input'), { inputType: 'deleteCompositionText', isComposing: false }));
  fromComposition(after, '日本', '日本');
  assert.deepEqual(after.rfb.log, typed(0x10065e5, 0x100672c));
  const before = page({ mac: true });
  compose(before, 'compositionstart', '');
  input(before, '日', true);
  fromComposition(before, '日本', '日本');
  compose(before, 'compositionend', '日本');
  assert.deepEqual(before.rfb.log, typed(0x10065e5, 0x100672c));
});

test('a key that commits a composition and is left to the field still arrives', () => {
  // WebKitGTK: the space's keydown comes while composing; its default action
  // commits the composition, then inserts the space the input method passed on.
  const p = page({ mac: false });
  compose(p, 'compositionstart', '');
  input(p, 'việt', true);
  deliver(p, 'keydown', { key: ' ', code: 'Space', keyCode: 32, isComposing: true });
  compose(p, 'compositionend', 'việt');
  input(p, 'việt', false);
  input(p, appended(p, ' '), false);
  assert.deepEqual(p.rfb.log, typed(0x76, 0x69, 0x1001ec7, 0x74, 0x20));
  // Text inserted with no key after a commit (the emoji picker, dictation) goes too.
  input(p, appended(p, '😀'), false);
  assert.deepEqual(p.rfb.log.slice(-2), typed(0x101f600));
});

test('an Enter that commits a composition and is left to the field arrives as Return', () => {
  const p = page({ mac: false });
  compose(p, 'compositionstart', '');
  input(p, 'việt', true);
  deliver(p, 'keydown', { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: true });
  compose(p, 'compositionend', 'việt');
  input(p, 'việt', false);
  input(p, appended(p, '\n'), false);
  assert.deepEqual(p.rfb.log, typed(0x76, 0x69, 0x1001ec7, 0x74, 0xff0d));
  // A tab in the textarea is the Tab key, as a newline is Return.
  input(p, appended(p, '\t'), false);
  assert.deepEqual(p.rfb.log.slice(-2), typed(0xff09));
});

test('a composition cut short by Esc sends nothing', () => {
  const p = page({ mac: true });
  compose(p, 'compositionstart', '');
  compose(p, 'compositionupdate', 'vi');
  input(p, 'vi', true);
  deliver(p, 'keydown', { key: 'Escape', code: 'Escape', keyCode: 229, isComposing: true });
  compose(p, 'compositionend', '');
  input(p, '', false);
  assert.deepEqual(p.rfb.log, []);
});

test('a press during a composition sends what stood once, then moves the textarea to the press', () => {
  const p = page({ mac: true });
  const area = keyTarget(p);
  compose(p, 'compositionstart', '');
  compose(p, 'compositionupdate', 'viêt');
  input(p, 'viêt', true);
  // The webview commits the composition as the textarea loses focus.
  area.onBlur = () => {
    compose(p, 'compositionend', 'viêt');
    input(p, 'viêt', false);
  };
  const press = Object.assign(new Event('mousedown', { cancelable: true }), { clientX: 300, clientY: 200, button: 0 });
  p.doc.dispatchEvent(press);
  assert.deepEqual(p.rfb.log, typed(0x76, 0x69, 0xea, 0x74));
  assert.equal(area.value, '');
  assert.deepEqual([area.style.left, area.style.top], ['300px', '200px']);
  assert.equal(p.doc.activeElement, area);
});

test('a composition cut short by the textarea losing focus sends what the webview commits, once', () => {
  const p = page({ mac: true });
  const area = keyTarget(p);
  compose(p, 'compositionstart', '');
  input(p, 'にほん', true);
  area.onBlur = () => compose(p, 'compositionend', 'にほん');
  area.blur();
  input(p, 'にほん', false);
  assert.deepEqual(p.rfb.log, typed(0x100306b, 0x100307b, 0x1003093));
});

// WebKitGTK's commit of a composition: the input that puts its text in the
// textarea, before the compositionend.
function fromComposition(p, value, data) {
  keyTarget(p).value = value;
  keyTarget(p).dispatchEvent(stamped(Object.assign(new Event('input'), { inputType: 'insertFromComposition', data, isComposing: false })));
}
// `vieetj` typed with ibus-unikey or Fcitx5's unikey: the preedit grows in the textarea.
function preeditViet(p) {
  compose(p, 'compositionstart', '');
  for (const [k, shown] of [['v', 'v'], ['i', 'vi'], ['e', 'vie'], ['e', 'viê'], ['t', 'viêt'], ['j', 'việt']]) {
    deliver(p, 'keydown', { key: k, code: letterCode(k), keyCode: 229, isComposing: true });
    compose(p, 'compositionupdate', shown);
    input(p, shown, true);
  }
}

// The page's events on Linux (WebKitGTK 2.52, ibus-unikey and Fcitx5) when
// the pane is left during a word: the webview commits it, then the input method
// commits it again with no compositionstart, and the textarea holds it twice.
// The repeat is an insertFromComposition, a compositionend or both. Mostly it
// comes 0-26 ms after the first commit with the window still focused, its blur
// after; now and then the blur comes first.
const repeats = {
  'an insertFromComposition and a compositionend': (p) => {
    fromComposition(p, appended(p, 'việt'), 'việt');
    compose(p, 'compositionend', 'việt');
  },
  'an insertFromComposition alone': (p) => fromComposition(p, appended(p, 'việt'), 'việt'),
  'a compositionend alone': (p) => {
    compose(p, 'compositionend', 'việt');
    input(p, appended(p, 'việt'), false);
  },
};
for (const [shape, repeat] of Object.entries(repeats)) {
  for (const blurFirst of [false, true]) {
    test(`a word cut short by leaving the pane arrives once (${shape}, blur ${blurFirst ? 'before' : 'after'} it)`, () => {
      const p = page({ mac: false });
      preeditViet(p);
      fromComposition(p, 'việt', 'việt');
      compose(p, 'compositionend', 'việt');
      if (blurFirst) p.win.dispatchEvent(new Event('blur'));
      deliver(p, 'keydown', { key: 'Process', code: '', keyCode: 229 });
      // The slowest repeat measured.
      later(26);
      repeat(p);
      if (!blurFirst) p.win.dispatchEvent(new Event('blur'));
      assert.deepEqual(p.rfb.log, typed(0x76, 0x69, 0x1001ec7, 0x74));
      // Back in the pane: the second copy in the textarea is never a
      // difference to send, and a space left to the field after it goes alone.
      p.win.dispatchEvent(new Event('focus'));
      input(p, appended(p, ' '), false);
      assert.deepEqual(p.rfb.log.slice(8), typed(0x20));
      // The next word goes as usual.
      deliver(p, 'keydown', { key: 'Process', code: 'KeyN', keyCode: 229 });
      compose(p, 'compositionstart', '');
      fromComposition(p, appended(p, 'nam'), 'nam');
      compose(p, 'compositionend', 'nam');
      assert.deepEqual(p.rfb.log.slice(10), typed(0x6e, 0x61, 0x6d));
    });
  }
  test(`a word typed again 400 ms after it, committed with no composition, arrives twice (${shape})`, () => {
    const p = page({ mac: false });
    preeditViet(p);
    fromComposition(p, 'việt', 'việt');
    compose(p, 'compositionend', 'việt');
    deliver(p, 'keydown', { key: 'Process', code: '', keyCode: 229 });
    later(400);
    repeat(p);
    assert.deepEqual(p.rfb.log, [...typed(0x76, 0x69, 0x1001ec7, 0x74), ...typed(0x76, 0x69, 0x1001ec7, 0x74)]);
  });
}

test("'好好': a 好 committed with no composition 400 ms after the first arrives too", () => {
  const p = page({ mac: false });
  compose(p, 'compositionstart', '');
  fromComposition(p, '好', '好');
  compose(p, 'compositionend', '好');
  later(400);
  mark(p, '好');
  assert.deepEqual(p.rfb.log, typed(0x100597d, 0x100597d));
});

test("'là là' as two compositions arrives twice", () => {
  const p = page({ mac: false });
  for (let i = 0; i < 2; i++) {
    compose(p, 'compositionstart', '');
    fromComposition(p, appended(p, 'là'), 'là');
    compose(p, 'compositionend', 'là');
  }
  assert.deepEqual(p.rfb.log, [...typed(0x6c, 0xe0), ...typed(0x6c, 0xe0)]);
});

// Fcitx5 Pinyin commits a mark with no preedit, in the same shape as the
// repeat above.
function mark(p, text) {
  deliver(p, 'keydown', { key: 'Process', code: '', keyCode: 229 });
  fromComposition(p, appended(p, text), text);
  compose(p, 'compositionend', text);
}

test('a commit with no composition while the pane has the focus still arrives', () => {
  const p = page({ mac: false });
  compose(p, 'compositionstart', '');
  fromComposition(p, '你好', '你好');
  compose(p, 'compositionend', '你好');
  // A comma right after a composition: other text than it, so not its repeat.
  mark(p, '，');
  mark(p, '……');
  assert.deepEqual(p.rfb.log, typed(0x1004f60, 0x100597d, 0x100ff0c, 0x1002026, 0x1002026));
  // Left and back: the same holds once the window has the focus again.
  p.win.dispatchEvent(new Event('blur'));
  p.win.dispatchEvent(new Event('focus'));
  p.rfb.log.length = 0;
  mark(p, '。');
  assert.deepEqual(p.rfb.log, typed(0x1003002));
});

test("'，，' typed fast arrives twice: two equal commits, neither after a composition", () => {
  const p = page({ mac: false });
  compose(p, 'compositionstart', '');
  fromComposition(p, '你好', '你好');
  compose(p, 'compositionend', '你好');
  mark(p, '，');
  mark(p, '，');
  assert.deepEqual(p.rfb.log, typed(0x1004f60, 0x100597d, 0x100ff0c, 0x100ff0c));
  // The first thing typed, before any composition.
  const fresh = page({ mac: false });
  mark(fresh, '，');
  mark(fresh, '，');
  assert.deepEqual(fresh.rfb.log, typed(0x100ff0c, 0x100ff0c));
});

test('the first comma after coming back to the pane arrives', () => {
  const p = page({ mac: false });
  compose(p, 'compositionstart', '');
  fromComposition(p, '你好', '你好');
  compose(p, 'compositionend', '你好');
  p.win.dispatchEvent(new Event('blur'));
  p.win.dispatchEvent(new Event('focus'));
  mark(p, '，');
  assert.deepEqual(p.rfb.log, typed(0x1004f60, 0x100597d, 0x100ff0c));
});

test('a press elsewhere in the page that commits an empty text first, then the word, sends the word once', () => {
  // WebKitGTK: compositionend "" as the textarea loses focus, then the real
  // text with no compositionstart.
  for (const late of [
    (p) => { fromComposition(p, 'việt', 'việt'); compose(p, 'compositionend', 'việt'); },
    (p) => { compose(p, 'compositionend', 'việt'); input(p, 'việt', false); },
  ]) {
    const p = page({ mac: false });
    preeditViet(p);
    keyTarget(p).onBlur = () => compose(p, 'compositionend', '');
    p.doc.dispatchEvent(Object.assign(new Event('mousedown', { cancelable: true }), { clientX: 300, clientY: 200, button: 0 }));
    late(p);
    assert.deepEqual(p.rfb.log, typed(0x76, 0x69, 0x1001ec7, 0x74));
  }
});

test('a composition cut short by the remote disconnecting sends nothing, even to the next remote', () => {
  const p = page({ mac: false });
  compose(p, 'compositionstart', '');
  input(p, 'việ', true);
  p.send({ t: 'closed', reason: 'gone' });
  p.send({ t: 'open' });
  const next = p.rfbs[1];
  next.serverInit();
  next.dispatchEvent(new Event('connect'));
  compose(p, 'compositionend', 'việ');
  input(p, 'việ', false);
  assert.deepEqual(p.rfb.log, []);
  assert.deepEqual(next.log, []);
  // The next composition reaches the new remote.
  deliver(p, 'keydown', { key: 'Process', code: 'KeyA', keyCode: 229 });
  compose(p, 'compositionstart', '');
  compose(p, 'compositionend', 'á');
  assert.deepEqual(next.log, typed(0xe1));
});

test('text committed before a disconnect never reaches the next remote', () => {
  // A Japanese typist commits, then starts the next word with the first still in the textarea.
  const p = page({ mac: false });
  compose(p, 'compositionstart', '');
  input(p, '日本', true);
  compose(p, 'compositionend', '日本');
  deliver(p, 'keydown', { key: 'Process', code: 'KeyN', keyCode: 229 });
  compose(p, 'compositionstart', '');
  input(p, '日本日本', true);
  p.send({ t: 'closed', reason: 'gone' });
  p.send({ t: 'open' });
  const next = p.rfbs[1];
  next.serverInit();
  next.dispatchEvent(new Event('connect'));
  compose(p, 'compositionend', '日本');
  input(p, '日本日本', false);
  assert.deepEqual(next.log, []);
  // What the person types next reaches the new remote, and only that.
  input(p, appended(p, ' '), false);
  assert.deepEqual(next.log, typed(0x20));
});

test('plain keys with no input method go through noVNC with their scancode', () => {
  const p = page({ mac: false });
  const keys = [['a', 'KeyA', 65], ['1', 'Digit1', 49], ['Enter', 'Enter', 13], ['ArrowLeft', 'ArrowLeft', 37]];
  for (const [k, code, keyCode] of keys) {
    const down = deliver(p, 'keydown', { key: k, code, keyCode });
    assert.equal(down.defaultPrevented, true);
    deliver(p, 'keyup', { key: k, code, keyCode });
  }
  assert.deepEqual(p.rfb.log, [
    ['key', 0x61, 'KeyA', true], ['key', 0x61, 'KeyA', false],
    ['key', 0x31, 'Digit1', true], ['key', 0x31, 'Digit1', false],
    ['key', 0xff0d, 'Enter', true], ['key', 0xff0d, 'Enter', false],
    ['key', 0xff51, 'ArrowLeft', true], ['key', 0xff51, 'ArrowLeft', false],
  ]);
});

test('ctrl and alt chords go through noVNC from the textarea', () => {
  const p = page({ mac: false });
  for (const [mod, modCode, keyCode, letter] of [['Control', 'ControlLeft', 17, 'c'], ['Alt', 'AltLeft', 18, 'f']]) {
    const flag = mod === 'Control' ? { ctrlKey: true } : { altKey: true };
    deliver(p, 'keydown', { key: mod, code: modCode, keyCode, location: 1, ...flag });
    deliver(p, 'keydown', { key: letter, code: letterCode(letter), keyCode: letter.toUpperCase().charCodeAt(0), ...flag });
    deliver(p, 'keyup', { key: letter, code: letterCode(letter), keyCode: letter.toUpperCase().charCodeAt(0), ...flag });
    deliver(p, 'keyup', { key: mod, code: modCode, keyCode, location: 1 });
  }
  assert.deepEqual(p.rfb.log.map(([, , code, down]) => [code, down]), [
    ['ControlLeft', true], ['KeyC', true], ['KeyC', false], ['ControlLeft', false],
    ['AltLeft', true], ['KeyF', true], ['KeyF', false], ['AltLeft', false],
  ]);
  assert.equal(p.rfb.log[1][1], 0x63);
});

test('with the textarea focused, cmd+letter is ctrl+letter on mac and cmd+v pastes', () => {
  const p = page({ mac: true });
  const events = [
    deliver(p, 'keydown', { key: 'Meta', code: 'MetaLeft', metaKey: true }),
    deliver(p, 'keydown', { key: 'c', code: 'KeyC', metaKey: true }),
    deliver(p, 'keyup', { key: 'c', code: 'KeyC', metaKey: true }),
    deliver(p, 'keydown', { key: 'v', code: 'KeyV', metaKey: true }),
    deliver(p, 'keyup', { key: 'v', code: 'KeyV', metaKey: true }),
    deliver(p, 'keyup', { key: 'Meta', code: 'MetaLeft' }),
  ];
  assert.deepEqual(events.map((e) => e.stopped), [true, true, true, true, true, true]);
  // Cmd+V is left to the webview, which fires the paste event at the textarea.
  assert.equal(events[3].defaultPrevented, false);
  const paste = Object.assign(new Event('paste', { cancelable: true }), {
    clipboardData: { getData: (type) => (type === 'text/plain' ? 'Xin chào' : '') },
  });
  p.doc.dispatchEvent(paste);
  assert.equal(paste.defaultPrevented, true);
  assert.equal(keyTarget(p).value, '');
  assert.deepEqual(p.rfb.log, [
    ['key', XK_Control_L, 'ControlLeft', true],
    ['key', 0x63, 'KeyC', true],
    ['key', 0x63, 'KeyC', false],
    ['key', XK_Control_L, 'ControlLeft', false],
    ['paste', 'Xin chào'],
    ...ctrlV,
  ]);
  assert.equal(p.doc.activeElement, keyTarget(p));
});

test('a mac dead key is a composition and arrives as é once', () => {
  const p = page({ mac: true });
  deliver(p, 'keydown', { key: 'Alt', code: 'AltLeft', keyCode: 18, location: 1, altKey: true });
  deliver(p, 'keydown', { key: 'Dead', code: 'KeyE', keyCode: 229, altKey: true });
  compose(p, 'compositionstart', '');
  compose(p, 'compositionupdate', '´');
  input(p, '´', true);
  deliver(p, 'keyup', { key: 'e', code: 'KeyE', keyCode: 69, altKey: true, isComposing: true });
  deliver(p, 'keyup', { key: 'Alt', code: 'AltLeft', keyCode: 18, location: 1, isComposing: true });
  deliver(p, 'keydown', { key: 'é', code: 'KeyE', keyCode: 229, isComposing: true });
  compose(p, 'compositionupdate', 'é');
  input(p, 'é', true);
  compose(p, 'compositionend', 'é');
  deliver(p, 'keyup', { key: 'e', code: 'KeyE', keyCode: 69 });
  assert.deepEqual(p.rfb.log.filter(([, , code]) => code !== 'AltLeft'), typed(0xe9));
});

test('a dead key on windows and linux keeps noVNC’s path', () => {
  const p = page({ mac: false });
  const dead = deliver(p, 'keydown', { key: 'Dead', code: 'Quote', keyCode: 222 });
  deliver(p, 'keyup', { key: 'Dead', code: 'Quote', keyCode: 222 });
  const letter = deliver(p, 'keydown', { key: 'é', code: 'KeyE', keyCode: 69 });
  assert.deepEqual([dead.defaultPrevented, letter.defaultPrevented], [true, true]);
  assert.deepEqual(p.rfb.log.filter(([, , , down]) => down), [['key', null, 'Quote', true], ['key', 0xe9, 'KeyE', true]]);
});

// The bytes the page sent the remote through noVNC's socket.
const sentBytes = (p) => [...Buffer.concat(p.posted.filter((m) => m.t === 'data').map((m) => Buffer.from(m.b64, 'base64')))];
// HARNESS_TEXT: type 200, padding, a big-endian length, the UTF-8 text.
function textMessage(text) {
  const utf8 = Buffer.from(text, 'utf8');
  return [200, 0, utf8.length >> 8, utf8.length & 0xff, ...utf8];
}
function commitText(p, text) {
  compose(p, 'compositionstart', '');
  input(p, text, true);
  compose(p, 'compositionend', text);
}

test("with text on, a committed 'việt nam' goes as one text message, no key", () => {
  const p = page({ mac: false, text: true });
  commitText(p, 'việt nam');
  assert.deepEqual(sentBytes(p), textMessage('việt nam'));
  assert.deepEqual(p.rfb.log, []);
});

test("with text on, a committed '日本語' goes as one text message", () => {
  const p = page({ mac: true, text: true });
  commitText(p, '日本語');
  assert.deepEqual(sentBytes(p), [200, 0, 0, 9, 0xe6, 0x97, 0xa5, 0xe6, 0x9c, 0xac, 0xe8, 0xaa, 0x9e]);
  assert.deepEqual(p.rfb.log, []);
});

test('a text over 4096 bytes goes as several messages, split between characters', () => {
  const p = page({ mac: false, text: true });
  // 5000 bytes; at 4096 the cut would fall inside an emoji.
  const text = `ab${'😀'.repeat(1249)}cd`;
  commitText(p, text);
  assert.deepEqual(sentBytes(p), [...textMessage(`ab${'😀'.repeat(1023)}`), ...textMessage(`${'😀'.repeat(226)}cd`)]);
  assert.deepEqual(p.rfb.log, []);
});

test('with text on, an ASCII-only commit still goes as keys', () => {
  const p = page({ mac: false, text: true });
  commitText(p, 'nam');
  assert.deepEqual(sentBytes(p), []);
  assert.deepEqual(p.rfb.log, typed(0x6e, 0x61, 0x6d));
});

test('with text off, a committed word goes as keysyms', () => {
  const p = page({ mac: false, text: false });
  commitText(p, 'việt');
  assert.deepEqual(sentBytes(p), []);
  assert.deepEqual(p.rfb.log, typed(0x76, 0x69, 0x1001ec7, 0x74));
});

// What reaches the remote, in order: each text message as ['text', its text],
// each key as noVNC's log has it.
function sentInOrder(p) {
  const sent = [];
  let read = p.posted.length;
  const texts = () => {
    for (const message of p.posted.slice(read)) {
      if (message.t !== 'data') continue;
      const bytes = Buffer.from(message.b64, 'base64');
      for (let at = 0; at < bytes.length; at += 4 + bytes.readUInt16BE(at + 2)) {
        sent.push(['text', bytes.subarray(at + 4, at + 4 + bytes.readUInt16BE(at + 2)).toString('utf8')]);
      }
    }
    read = p.posted.length;
  };
  p.rfb.sendKey = (...key) => {
    texts();
    sent.push(['key', ...key]);
  };
  return () => {
    texts();
    return sent;
  };
}

// The CLI refuses a text message that holds a control character.
test("with text on, a committed 'việt\\nnam' goes as text, Return, then keys, in order", () => {
  const p = page({ mac: false, text: true });
  const sent = sentInOrder(p);
  commitText(p, 'việt\nnam');
  assert.deepEqual(sent(), [['text', 'việt'], ...typed(0xff0d, 0x6e, 0x61, 0x6d)]);
});

test('with text on, a tab in a committed text goes as Tab between its text messages', () => {
  const p = page({ mac: false, text: true });
  const sent = sentInOrder(p);
  commitText(p, '日本\t語');
  assert.deepEqual(sent(), [['text', '日本'], ...typed(0xff09), ['text', '語']]);
  // \r is Return, \b BackSpace; any other control character goes nowhere.
  commitText(p, 'é\r\b\x01ü');
  assert.deepEqual(sent().slice(4), [['text', 'é'], ...typed(0xff0d, 0xff08), ['text', 'ü']]);
});

// WebKitGTK's line break inside a text the input method commits (Fcitx5's
// clipboard list): an input of its own, with no data and no key.
function lineBreak(p, value, inputType, isComposing) {
  keyTarget(p).value = value;
  keyTarget(p).dispatchEvent(stamped(Object.assign(new Event('input'), { inputType, data: null, isComposing })));
}
// Two lines committed at one instant, measured on Linux (WebKitGTK 2.52, Fcitx5):
// one composition around both parts, its compositionend the whole text.
// Also tried: a composition around each part, and none at all.
const twoLines = {
  'one composition around both': (p, first, second, inputType) => {
    compose(p, 'compositionstart', '');
    fromComposition(p, appended(p, first), first);
    lineBreak(p, appended(p, '\n'), inputType, true);
    fromComposition(p, appended(p, second), second);
    compose(p, 'compositionend', `${first}\n${second}`);
  },
  'a composition around each part': (p, first, second, inputType) => {
    compose(p, 'compositionstart', '');
    fromComposition(p, appended(p, first), first);
    compose(p, 'compositionend', first);
    lineBreak(p, appended(p, '\n'), inputType, false);
    compose(p, 'compositionstart', '');
    fromComposition(p, appended(p, second), second);
    compose(p, 'compositionend', second);
  },
  'no composition': (p, first, second, inputType) => {
    fromComposition(p, appended(p, first), first);
    lineBreak(p, appended(p, '\n'), inputType, false);
    fromComposition(p, appended(p, second), second);
  },
};
for (const [shape, lines] of Object.entries(twoLines)) {
  for (const inputType of ['insertParagraph', 'insertLineBreak']) {
    test(`two lines an input method commits arrive with Return between them (${shape}, ${inputType})`, () => {
      const p = page({ mac: false, text: true });
      const sent = sentInOrder(p);
      deliver(p, 'keydown', { key: 'Process', code: 'Digit1', keyCode: 229 });
      lines(p, 'một', 'hai', inputType);
      assert.deepEqual(sent(), [['text', 'một'], ...typed(0xff0d, 0x68, 0x61, 0x69)]);
      // The same line twice is not the input method's repeat of the first.
      lines(p, 'một', 'một', inputType);
      assert.deepEqual(sent().slice(9), [['text', 'một'], ...typed(0xff0d), ['text', 'một']]);
    });
  }
}

test('an Enter noVNC sent goes once, even if the webview also breaks the line', () => {
  const p = page({ mac: false });
  deliver(p, 'keydown', { key: 'Enter', code: 'Enter', keyCode: 13 });
  lineBreak(p, '\n', 'insertParagraph', false);
  deliver(p, 'keyup', { key: 'Enter', code: 'Enter', keyCode: 13 });
  assert.deepEqual(p.rfb.log, [['key', 0xff0d, 'Enter', true], ['key', 0xff0d, 'Enter', false]]);
});
// WebKitGTK puts any text selected in a field in the computer's X PRIMARY
// selection (middle-click paste): what was typed may not stay in the
// textarea once it has gone, nor be selected by the page.
const commits = {
  "WebKitGTK's insertFromComposition, then compositionend": (p) => {
    preeditViet(p);
    fromComposition(p, 'việt', 'việt');
    compose(p, 'compositionend', 'việt');
  },
  'compositionend, then the input that puts the text in': (p) => {
    compose(p, 'compositionstart', '');
    input(p, 'viêt', true);
    compose(p, 'compositionend', 'việt');
    input(p, 'việt', false);
  },
  "WebKit's two inputs after compositionend": (p) => {
    compose(p, 'compositionstart', '');
    input(p, 'viêt', true);
    compose(p, 'compositionend', 'việt');
    input(p, '', false);
    input(p, 'việt', false);
  },
  'a commit with no composition': (p) => mark(p, 'việt'),
  'two lines in one composition': (p) => twoLines['one composition around both'](p, 'một', 'hai', 'insertParagraph'),
  'two lines with no composition': (p) => twoLines['no composition'](p, 'một', 'hai', 'insertLineBreak'),
};
for (const [shape, commitIt] of Object.entries(commits)) {
  test(`once a commit has gone the textarea is empty and nothing in it was selected (${shape})`, () => {
    const p = page({ mac: false });
    commitIt(p);
    assert.notDeepEqual(p.rfb.log, []);
    assert.equal(keyTarget(p).value, '');
    assert.deepEqual(keyTarget(p).selected, []);
  });
}

test('after a commit empties the textarea, a key left to the field, the repeat and the next word go as before', () => {
  const p = page({ mac: false });
  preeditViet(p);
  fromComposition(p, 'việt', 'việt');
  compose(p, 'compositionend', 'việt');
  // The input method's repeat of the word is still dropped.
  deliver(p, 'keydown', { key: 'Process', code: '', keyCode: 229 });
  fromComposition(p, appended(p, 'việt'), 'việt');
  compose(p, 'compositionend', 'việt');
  // A space the input method leaves to the field goes once.
  input(p, appended(p, ' '), false);
  deliver(p, 'keydown', { key: 'Process', code: 'KeyN', keyCode: 229 });
  compose(p, 'compositionstart', '');
  input(p, appended(p, 'n'), true);
  fromComposition(p, keyTarget(p).value, 'n');
  compose(p, 'compositionend', 'n');
  assert.deepEqual(p.rfb.log, typed(0x76, 0x69, 0x1001ec7, 0x74, 0x20, 0x6e));
  assert.deepEqual(keyTarget(p).selected, []);
});

test('the committed html equals a fresh build', async () => {
  const committed = readFileSync(new URL('../../assets/browser/browser_viewer.html', import.meta.url), 'utf8');
  assert.equal(committed, await buildViewerHtml());
});
