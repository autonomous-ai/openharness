// The Browser pane's keyboard target. noVNC's Keyboard prevents every keydown
// on its canvas, so no input method could run there: Vietnamese Telex, Chinese,
// Japanese and Mac dead keys reached the remote as raw keys. Keys go to a
// hidden textarea instead. noVNC's Keyboard listens on it for every key an
// input method leaves alone; what an input method commits goes to the remote
// as one text message when it has a non-ASCII character and the remote takes
// one, else as keysyms. One path for WKWebView, WebView2 and WebKitGTK.

// noVNC sends a key with a scancode as a QEMU extended key event; with a code
// it has no scancode for, as a plain KeyEvent by keysym, which Xvnc maps even
// when its US layout lacks the character.
const NO_SCANCODE = 'Unidentified';
const XK_BackSpace = 0xff08;
const XK_Tab = 0xff09;
const XK_Return = 0xff0d;
// An input method's repeat of the word just committed came 0-26 ms after it
// (WebKitGTK 2.52 with ibus-unikey and Fcitx5, measured on Linux); a person
// typing the word again takes longer than 300 ms.
const REPEAT_MS = 300;

// noVNC's keysym table: Latin-1 is its own keysym, any other code point is
// 0x01000000 plus the code point. A newline, a tab or a backspace in the text
// is the key the input method left to the field; X has no keysym for those
// characters, and none for any other control character (null: nothing goes).
function keysymOf(codePoint) {
  if (codePoint === 0x0a || codePoint === 0x0d) return XK_Return;
  if (codePoint === 0x09) return XK_Tab;
  if (codePoint === 0x08) return XK_BackSpace;
  if (codePoint < 0x20 || codePoint === 0x7f) return null;
  if ((codePoint >= 0x20 && codePoint <= 0x7e) || (codePoint >= 0xa0 && codePoint <= 0xff)) return codePoint;
  return 0x01000000 + codePoint;
}

// sendKey(keysym, code, down) reaches the remote, or nothing while none is
// connected. sendText(text) is false when the remote takes no text message.
export function createKeyTarget(win, sendKey, sendText) {
  const doc = win.document;
  const area = doc.createElement('textarea');
  // Nothing may change what is typed on its way: no spelling, corrections,
  // capitals, completions or smart quotes.
  for (const [name, value] of [
    ['spellcheck', 'false'], ['autocorrect', 'off'], ['autocapitalize', 'off'], ['autocomplete', 'off'], ['tabindex', '-1'],
  ]) area.setAttribute(name, value);
  // A 1 px field the input method can still place its candidate list by.
  area.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;margin:0;padding:0;border:0;outline:none;'
    + 'opacity:0;resize:none;overflow:hidden;white-space:pre;pointer-events:none';
  doc.body.appendChild(area);

  // Between the webview's compositionstart and compositionend.
  let composing = false;
  // A composition whose text has not been sent. Its first non-empty commit
  // closes it; an empty one (a press elsewhere commits "" before the text)
  // leaves it open.
  let open = false;
  // The text of the composition the last commit closed; null once anything
  // else is typed. WebKitGTK commits a word cut short by leaving the pane, then
  // the input method commits it again with no compositionstart, before or after
  // the window's blur: a commit with none open that repeats it within
  // REPEAT_MS is dropped. Any other commit with none open is the input method
  // committing with no preedit (Pinyin's '，', also twice in a row; '好' typed
  // again).
  let closed = null;
  // The timeStamp of the event that closed it.
  let closedAt = 0;
  // The remote went away during this composition: its text goes nowhere.
  let gone = false;
  // The text an insertFromComposition committed and put in the textarea, ahead
  // of its compositionend ('' when it carried none); null with none to come.
  let inserted = null;
  // After a compositionend, until the textarea holds the text just sent: WebKit
  // fires input events on its way there (the composition removed, then its
  // text), which send nothing. Text past it (a space the input method left to
  // the field, an emoji) goes as on the rewrite path.
  let settling = false;
  // The textarea's text as the remote has it, for the rewrite path's difference.
  let last = '';
  // Codes whose first keydown the input method took: noVNC never saw it, so
  // their keyup is not its. A repeat it takes of a key noVNC sent down (Windows
  // repeats a held Shift) leaves the keyup to noVNC, or the key stays down.
  const claimed = new Set();
  // The code of a key noVNC has down: a line break the webview inserts for it
  // is that key's, which noVNC sent already.
  let keyed = null;

  function press(keysym) {
    if (keysym === null) return;
    sendKey(keysym, NO_SCANCODE, true);
    sendKey(keysym, NO_SCANCODE, false);
  }
  // Xvnc puts a keysym its layout lacks on a spare keycode and reuses one when
  // none is left, and Chrome can read a reused keycode by its old letter: a
  // non-ASCII text goes whole where the remote can type it. The CLI refuses a
  // text message holding a control character: each goes as its key, in order.
  function type(text) {
    if (text) closed = null;
    for (const run of text.match(/[\x00-\x1f\x7f]|[^\x00-\x1f\x7f]+/g) || []) {
      if (/[^\x00-\x7f]/.test(run) && sendText(run)) continue;
      for (const character of run) press(keysymOf(character.codePointAt(0)));
    }
  }
  // at: the timeStamp of the event that commits it.
  function commit(text, at) {
    if (!text) return;
    const repeated = !open && text === closed && at - closedAt < REPEAT_MS;
    if (gone) gone = false;
    else if (!repeated) type(text);
    closed = open ? text : null;
    closedAt = at;
    open = false;
  }
  function empty() {
    area.value = '';
    last = '';
  }
  // WebKitGTK puts text selected in a field in the computer's X PRIMARY
  // selection; it selects a composition's text itself as it commits it. What
  // was typed leaves the textarea once it has gone and no composition is open.
  function sent() {
    if (!composing) empty();
  }

  const claims = (e) => e.isComposing || e.keyCode === 229 || e.key === 'Process';
  // Capture, so it runs before noVNC's Keyboard on the same textarea.
  area.addEventListener('keydown', (e) => {
    settling = false;
    if (claims(e)) {
      // Not prevented: the webview hands it to the input method.
      e.stopImmediatePropagation();
      if (!e.repeat) claimed.add(e.code);
      keyed = null;
      return;
    }
    claimed.delete(e.code);
    keyed = e.code;
    closed = null;
    empty();
  }, true);
  area.addEventListener('keyup', (e) => {
    if (e.code === keyed) keyed = null;
    if (claimed.delete(e.code)) e.stopImmediatePropagation();
  }, true);

  area.addEventListener('compositionstart', () => {
    composing = true;
    open = true;
    gone = false;
    inserted = null;
    settling = false;
  });
  // Whatever the webview commits goes once, also when Esc, a press or a lost
  // focus cuts the composition short; an empty commit sends nothing.
  area.addEventListener('compositionend', (e) => {
    composing = false;
    const text = e.data || '';
    if (inserted !== null) {
      // Its input committed it already, unless that carried no text.
      if (!inserted) commit(text, e.timeStamp);
      inserted = null;
      empty();
      return;
    }
    commit(text, e.timeStamp);
    last += text;
    settling = true;
  });
  // Input methods that rewrite letters through the field rather than compose
  // them (ibus-unikey's surrounding-text mode): the difference goes, BackSpaces
  // then the new text. Unproven until ibus-unikey has been tried on Linux.
  area.addEventListener('input', (e) => {
    // A commit, never a difference: what it put in the textarea is accounted for.
    if (e.inputType === 'insertFromComposition') {
      // Settling: a WebKit that fires it after its compositionend, which sent it.
      if (!settling) {
        inserted = e.data || '';
        commit(inserted, e.timeStamp);
      }
      settling = false;
      last = area.value;
      sent();
      return;
    }
    // WebKitGTK gives a line break inside a committed text (Fcitx5's clipboard
    // list) as an input of its own between the commits of its parts, also
    // within their composition. Its Return closes the word before it, so the
    // same line again is no repeat.
    if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
      if (keyed === null) type('\n');
      last = area.value;
      sent();
      return;
    }
    // Chromium's input for a composition comes before its compositionend.
    if (composing || e.isComposing) return;
    const settled = settling;
    if (settling) {
      if (!area.value.startsWith(last)) return;
      settling = false;
    }
    const before = Array.from(last);
    const after = Array.from(area.value);
    let same = 0;
    while (same < before.length && same < after.length && before[same] === after[same]) same++;
    for (let i = same; i < before.length; i++) press(XK_BackSpace);
    type(after.slice(same).join(''));
    last = area.value;
    // An input method that rewrites through the field reads what it holds.
    if (settled) empty();
  });

  // A press ends a composition where it was typed (the webview commits or
  // drops it as the field loses focus), and the candidate list of the next
  // one opens where the person clicked. Capture: before noVNC sends the press.
  doc.addEventListener('mousedown', (e) => {
    if (composing) area.blur();
    empty();
    area.style.left = `${e.clientX}px`;
    area.style.top = `${e.clientY}px`;
    area.focus({ preventScroll: true });
  }, true);

  return {
    focus() {
      area.focus({ preventScroll: true });
    },
    // noVNC 1.7.0's Keyboard listens on its _target from the handshake on:
    // package.json pins the version exactly, and build.mjs fails on one that
    // renames either.
    attach(rfb) {
      rfb.focusOnClick = false;
      rfb._keyboard._target = area;
    },
    // The remote is gone: nothing typed so far goes anywhere. A composition
    // keeps the textarea, and with it the text last says was sent, so none of
    // it is a difference to send.
    remoteGone() {
      claimed.clear();
      gone = open;
      if (!composing) empty();
    },
  };
}
