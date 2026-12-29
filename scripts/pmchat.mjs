#!/usr/bin/env node
// pmchat: a shared, end-to-end encrypted doorbell for coding agents on different machines or accounts, over ntfy.
// Messages are one-line pings (normally a GitHub link); the real content lives elsewhere. Everyone holding the code
// derives the same ntfy topic and AES key from it, so the server only ever sees an opaque topic and ciphertext.
// The code says only that a member sent a message, not which one: each name signs with its own Ed25519 key, made on its
// own machine by its own harness, and readers check the signature against the roster beside this script, whose every
// change is a reviewed pull request the PM merges (#5931).
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, hkdfSync,
  randomBytes, sign, verify } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { constants, homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const CODE = /^pmc1-[A-Za-z0-9_-]{43}$/;
const NAME = /^[a-z0-9][a-z0-9:._-]{0,63}$/;
const POSITION = /^[A-Za-z0-9_-]{1,64}$/; // an ntfy message id, or a unix time on a first run
const DURATION = /^[1-9][0-9]{0,5}[smhd]$/;
const MAX_TEXT = 300;
const MAX_LINE = 64 * 1024;
const REQUEST_TIMEOUT = 10_000; // a publish, or the first run's look-up of the newest message
const READ_TIMEOUT = 30_000;
const CONNECT_TIMEOUT = 15_000;
const IDLE_TIMEOUT = 120_000; // ntfy sends a keepalive every 45 s; silence past this means a dead connection
const BACKOFF_MIN = 1_000;
const BACKOFF_MAX = 30_000;
const STABLE = 30_000; // a stream that stayed up this long resets the backoff
const SEEN_MAX = 1024; // ids remembered across reconnects within one listen, to drop a message delivered twice
const PUBLIC = /^pmk1-[A-Za-z0-9_-]{43}$/;
const ROSTER_NAME = /^(pm|leader:[0-9a-f]{1,64})$/; // the names the docs define: none that only looks like another
const WINDOW = 10 * 60_000; // a signed message's own time may be this far from the server's, or it is an old one sent again
const ROSTER_MAX = 64 * 1024;

const USAGE = `usage: pmchat new
       pmchat join <code>
       pmchat key --as <name> [--new]
       pmchat send --as <name> --to <name|all> <text...>
       pmchat listen --as <name> [--once]
       pmchat read --as <name> [--since <duration, e.g. 1h>]`;

class Exit extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const usage = (why) => new Exit(2, why ? `pmchat: ${why}\n${USAGE}` : USAGE);

const home = () => process.env.PMCHAT_HOME || join(homedir(), '.pmchat');
const base = () => (process.env.PMCHAT_URL || 'https://ntfy.sh').replace(/\/+$/, '');
const rosterPath = () => process.env.PMCHAT_ROSTER || fileURLToPath(new URL('./pmchat-roster.json', import.meta.url));
// ':' is legal in names but not in Windows file names, and Windows drops a trailing '.', so `a.` would be `a`'s file.
const fileName = (name) => name.replace(/[:.]/g, (c) => (c === ':' ? '%3a' : '%2e'));
const positionFile = (name) => join(home(), `since-${fileName(name)}`);
// ntfy keeps a message's time in whole seconds and answers since=<id> from that time, so the message at the position
// and every other one of its second come back on each new listen or read: the ids handled last are kept to skip them.
const seenFile = (name) => join(home(), `seen-${fileName(name)}`);
const SEEN_KEPT = 64;
// The signed rings handled, by a hash of their signature, each a sender's own: a ring posted again, by anyone who sees
// the topic, gets a new id but the same signature. Apart from the ids, so posts that are no such ring cannot push one out.
const rungFile = (name) => join(home(), `rung-${fileName(name)}`);
const RUNG_KEPT = 1024;
const keyFile = (name) => join(home(), `id-${fileName(name)}`);

// The calling harness, { id, name }, as `harness whoami` gives it; null for the person, or when it cannot be told. A key
// is its maker's, by the harness's id (names repeat across tabs), so a harness that slips (the PM sending --as a
// leader) is stopped. It reads the caller's own environment, so it stops a mistake, not a hostile process of the same
// OS user: only separate OS users stop that.
function caller() {
  // No shell, and run from the home folder: on Windows `harness` is harness.exe, and the search for it would look in
  // the current folder, a checkout of anyone's pull request, before PATH.
  const r = spawnSync('harness', ['whoami', '--json'], {
    cwd: homedir(), encoding: 'utf8', timeout: REQUEST_TIMEOUT, stdio: ['ignore', 'pipe', 'ignore'],
  });
  try {
    const c = JSON.parse(r.stdout)?.context?.caller;
    const word = (v) => typeof v === 'string' && /^[\x21-\x7e]{1,128}$/.test(v);
    return c?.kind === 'agent' && word(c.id) && word(c.name) ? { id: c.id, name: c.name } : null;
  } catch {
    return null;
  }
}
const shown = (who) => (who ? `${who.name}, ${who.id}` : 'the person');

// This machine's key for a name: its owner and its private key, or null when there is none.
function readKey(name) {
  const broken = () => new Exit(3, `pmchat: the key for ${name} cannot be read; run: pmchat key --as ${name} --new`);
  let id;
  try {
    id = JSON.parse(readFileSync(keyFile(name), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw broken();
  }
  if (typeof id?.owner?.id !== 'string' || typeof id.owner.name !== 'string' || typeof id.key !== 'string') throw broken();
  try {
    return { owner: id.owner, key: createPrivateKey({ key: Buffer.from(id.key, 'base64url'), format: 'der', type: 'pkcs8' }) };
  } catch {
    throw broken();
  }
}

const publicLine = (key) => 'pmk1-' + createPublicKey(key).export({ format: 'jwk' }).x;

// The roster in its one form: names sorted, two-space indent, each a name the docs define with a valid public line. Any
// other spelling (a duplicate name, which JSON reads as the last; an escaped one) could hide which key a change makes.
// Line ends and the last newline change no name or key: a Windows checkout may give CRLF.
const rosterText = (roster) => JSON.stringify(Object.fromEntries(Object.entries(roster).sort(([a], [b]) => (a < b ? -1 : 1))), null, 2) + '\n';
// A key whose point has small order, or is spelled with y at or past p, is no key: a signature anyone can make may check
// against it. libsodium's list, compared with the sign bit cleared: 0, 1, the two points of order 8, p - 1, p, p + 1.
const SMALL_ORDER = new Set([
  '0000000000000000000000000000000000000000000000000000000000000000', '0100000000000000000000000000000000000000000000000000000000000000',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05', 'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f', 'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
]);
const P = 2n ** 255n - 19n;
function strongPoint(bytes) {
  const y = Buffer.from(bytes);
  y[31] &= 0x7f;
  return !SMALL_ORDER.has(y.toString('hex')) && BigInt('0x' + Buffer.from(y).reverse().toString('hex')) < P;
}
const publicX = (line) => typeof line === 'string' && PUBLIC.test(line)
  && Buffer.from(line.slice(5), 'base64url').toString('base64url') === line.slice(5)
  && strongPoint(Buffer.from(line.slice(5), 'base64url'));
let rosterTold = false;

// The roster's public key for a name; null when it lists none for it; false when the roster lists no one. Read at each
// message, so a pulled change counts at once in a running listen; a roster that cannot be read, or is not in its one
// form, lists no one, and every message reads unverified.
function rosterKey(name) {
  let roster;
  try {
    if (statSync(rosterPath()).size > ROSTER_MAX) throw new Error('too large');
    const raw = readFileSync(rosterPath(), 'utf8').replaceAll('\r\n', '\n');
    roster = JSON.parse(raw);
    if (!roster || typeof roster !== 'object' || Array.isArray(roster) || raw.trimEnd() !== rosterText(roster).trimEnd()
        || !Object.entries(roster).every(([n, line]) => ROSTER_NAME.test(n) && publicX(line))) throw new Error('not its one form');
  } catch {
    if (!rosterTold) process.stderr.write('pmchat: the roster is not in its one form, or cannot be read; it lists no one\n');
    rosterTold = true;
    return false;
  }
  if (!Object.hasOwn(roster, name)) return null;
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: roster[name].slice(5) }, format: 'jwk' });
}

// What a v2 signature covers: the version, the topic (so a message cannot move to another team's) and the message.
const signed = (topic, m) => Buffer.from(`pmchat v2\n${topic}\n${m}`, 'utf8');

function codeBytes(code) {
  if (!CODE.test(code)) return null;
  const bytes = Buffer.from(code.slice(5), 'base64url');
  // Rejects the non-canonical spellings base64url decoding would quietly accept.
  return bytes.length === 32 && bytes.toString('base64url') === code.slice(5) ? bytes : null;
}

function channel() {
  let code;
  try {
    code = readFileSync(join(home(), 'code'), 'utf8').trim();
  } catch (err) {
    if (err.code === 'ENOENT') throw new Exit(3, 'pmchat: no code; run: pmchat join <code>');
    throw err;
  }
  const bytes = codeBytes(code);
  if (!bytes) throw new Exit(3, 'pmchat: the saved code is not valid; run: pmchat join <code>');
  const derive = (info, length) => Buffer.from(hkdfSync('sha256', bytes, Buffer.alloc(0), info, length));
  return { topic: 'pmc-' + derive('pmchat topic', 12).toString('hex'), key: derive('pmchat key', 32) };
}

function ensureHome() {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  chmodSync(home(), 0o700);
}

// Written beside the target and renamed over it, so a crash never leaves half a file.
function writePrivate(path, text) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

function readPosition(name) {
  try {
    const pos = readFileSync(positionFile(name), 'utf8').trim();
    return POSITION.test(pos) ? pos : null;
  } catch {
    return null;
  }
}
const savePosition = (name, pos) => writePrivate(positionFile(name), pos + '\n');

function readIds(path) {
  try {
    return readFileSync(path, 'utf8').split('\n').filter((id) => POSITION.test(id));
  } catch {
    return [];
  }
}

// A first run starts after the newest message there is now, not from history. Every request names a position: ntfy.sh
// can replay a message published a moment before a subscription that names none. A server without since=latest, or
// an empty topic, gives the current time instead.
async function startPosition(topic, me) {
  let id = null;
  try {
    const res = await fetch(`${base()}/${topic}/json?poll=1&since=latest`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT) });
    if (res.ok) {
      for await (const line of lines(res.body)) {
        try {
          const ev = JSON.parse(line);
          if (ev?.event === 'message' && POSITION.test(ev.id)) id = ev.id;
        } catch {}
      }
    } else {
      await res.body?.cancel();
    }
  } catch {}
  if (id) await keepSecond(topic, me, id);
  return id ?? String(Math.floor(Date.now() / 1000));
}

// The messages ntfy gives again from a first position (its own and the rest of its second) are history: kept as handled.
async function keepSecond(topic, me, id) {
  const ids = [id];
  try {
    const res = await fetch(`${base()}/${topic}/json?poll=1&since=${id}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT) });
    if (res.ok) {
      for await (const line of lines(res.body)) {
        try {
          const ev = JSON.parse(line);
          if (ev?.event === 'message' && POSITION.test(ev.id) && !ids.includes(ev.id)) ids.push(ev.id);
        } catch {}
      }
    } else {
      await res.body?.cancel();
    }
  } catch {}
  writePrivate(seenFile(me), ids.slice(-SEEN_KEPT).join('\n') + '\n');
}

function seal(key, payload) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, ct, cipher.getAuthTag()]).toString('base64url');
}

// Control and format characters (newlines, escapes, bidi overrides, zero-width and tag characters), private-use and
// unassigned code points, and variation selectors become one space: a line must stay one honest line, with nothing in
// it a person cannot see but a model reads.
const clean = (text) => text.replace(/[\p{C}\p{Zl}\p{Zp}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}]+/gu, ' ').trim();
const length = (text) => [...text].length;

// The message, or null for anything that is not a well-formed message sealed with this key. [unverified]: why its
// sender is not known to be who it says, or undefined when its signature checks against the roster at [time] (ms).
function open({ topic, key }, body, time) {
  try {
    if (typeof body !== 'string' || body.length > MAX_LINE) return null;
    const raw = Buffer.from(body, 'base64url');
    if (raw.length < 12 + 16 + 2) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const plain = Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]);
    const sealed = JSON.parse(plain.toString('utf8'));
    let msg;
    let unverified;
    let sig;
    if (sealed?.v === 1) {
      // The format before #5931, read until every copy sends signed messages.
      msg = sealed;
      unverified = 'not signed';
    } else if (sealed?.v === 2 && typeof sealed.m === 'string' && typeof sealed.sig === 'string') {
      // Text that is not well-formed is signed as one thing (UTF-8 makes a lone surrogate U+FFFD) and shown as another.
      if (!sealed.m.isWellFormed()) return null;
      msg = JSON.parse(sealed.m);
      if (typeof msg?.ts !== 'number' || !Number.isFinite(msg.ts)) return null;
      const from = typeof msg.from === 'string' && NAME.test(msg.from) ? rosterKey(msg.from) : null;
      const bytes = Buffer.from(sealed.sig, 'base64url');
      if (from === false) unverified = 'the roster lists no one';
      else if (!from) unverified = `${msg.from} has no key in the roster`;
      else if (!verify(null, signed(topic, sealed.m), from, bytes)) unverified = 'bad signature';
      else {
        // Its sender's own: known by these bytes (every spelling of them decodes to the same), whether it is new or old.
        sig = bytes;
        // The window is the server's word on when it took the message: an event with no time of its own has none.
        if (!Number.isFinite(time) || Math.abs(time - msg.ts) > WINDOW) unverified = 'old';
      }
    } else {
      return null;
    }
    if (typeof msg.from !== 'string' || typeof msg.to !== 'string') return null;
    if (!NAME.test(msg.from) || !NAME.test(msg.to) || typeof msg.text !== 'string') return null;
    const text = clean(msg.text);
    if (!text || length(text) > MAX_TEXT) return null;
    // [sig]: only a signature that checked, so a copy that fails cannot mark the real ring as one already rung.
    return { from: msg.from, to: msg.to, text, unverified, sig };
  } catch {
    return null;
  }
}

// A short reason for stderr that never carries the URL (the topic is derived from the code).
function why(err) {
  if (err instanceof Exit) return err.message;
  if (err?.name === 'TimeoutError') return 'timed out';
  if (err?.pmchat) return err.pmchat;
  return err?.cause?.code || err?.code || err?.name || 'error';
}

function names(values, keys) {
  for (const k of keys) {
    if (values[k] === undefined) throw usage(`--${k} is required`);
    if (!NAME.test(values[k])) throw usage(`--${k} must match ${NAME.source}`);
  }
  if (values.as === 'all') throw usage('"all" is not a name to send or listen as');
}

function parse(args, options) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (err) {
    throw usage(err.message);
  }
}

// Lines of a response body, each at most MAX_LINE characters; a longer line is dropped whole. onChunk runs on every
// chunk, so a caller can tell a quiet stream from a dead one.
async function* lines(body, onChunk) {
  const decoder = new TextDecoder();
  let buf = '';
  let dropping = false;
  for await (const chunk of body) {
    onChunk?.();
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (dropping) dropping = false;
      else if (line.length <= MAX_LINE) yield line;
    }
    if (buf.length > MAX_LINE) {
      buf = '';
      dropping = true;
    }
  }
  if (!dropping && buf) yield buf;
}

// Handles one ntfy event: prints it if it is for `me`, then moves the saved position past it.
// [history]: a --since window asked for on purpose prints what it covers, even what was handled before.
function reader(me, chan, onMine, history = false) {
  const kept = history ? [] : readIds(seenFile(me));
  const seen = new Set(kept);
  // The rung list is kept on disk by every read: a --since read prints its window again, the rung ones too, but a ring
  // it shows first is one rung, and so remembered.
  const rung = readIds(rungFile(me));
  const stored = new Set(rung);
  const rang = history ? new Set() : new Set(rung);
  return (line) => {
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (ev?.event !== 'message' || typeof ev.id !== 'string' || !POSITION.test(ev.id) || seen.has(ev.id)) return;
    const msg = open(chan, ev.message, typeof ev.time === 'number' ? ev.time * 1000 : NaN);
    const sigId = msg?.sig && createHash('sha256').update(msg.sig).digest().subarray(0, 16).toString('base64url');
    const again = Boolean(sigId && rang.has(sigId));
    if (sigId && !again) rang.add(sigId);
    if (sigId && !stored.has(sigId)) {
      stored.add(sigId);
      rung.push(sigId);
      for (const out of rung.splice(0, Math.max(0, rung.length - RUNG_KEPT))) {
        stored.delete(out);
        if (!history) rang.delete(out);
      }
      writePrivate(rungFile(me), rung.join('\n') + '\n');
    }
    seen.add(ev.id);
    if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value);
    kept.push(ev.id);
    kept.splice(0, Math.max(0, kept.length - SEEN_KEPT));
    writePrivate(seenFile(me), kept.join('\n') + '\n');
    const mine = Boolean(msg && !again && msg.from !== me && (msg.to === me || msg.to === 'all'));
    // An unverified ring still prints and wakes: it is acted on only through its GitHub link, never on its sender's word.
    if (mine) {
      process.stdout.write(msg.unverified
        ? `[UNVERIFIED ${msg.from} → ${msg.to}] ${msg.text} (${msg.unverified})\n`
        : `[${msg.from} → ${msg.to}] ${msg.text}\n`);
    }
    savePosition(me, ev.id);
    if (mine) onMine?.();
    return ev.id;
  };
}

function cmdNew(args) {
  if (args.length) throw usage();
  process.stdout.write(`pmc1-${randomBytes(32).toString('base64url')}\n`);
}

function cmdJoin(args) {
  if (args.length !== 1) throw usage();
  if (!codeBytes(args[0])) throw new Exit(2, 'pmchat: not a pmchat code (pmc1- and 43 characters)');
  ensureHome();
  for (const f of readdirSync(home())) {
    // The rung lists stay: a ring's signature covers its topic, so one of another code is never in them by mistake.
    if (f.startsWith('since-') || f.startsWith('seen-')) rmSync(join(home(), f), { force: true });
  }
  writePrivate(join(home(), 'code'), args[0] + '\n');
  process.stdout.write('joined\n');
}

function cmdKey(args) {
  const { values, positionals } = parse(args, { as: { type: 'string' }, new: { type: 'boolean' } });
  if (positionals.length) throw usage();
  names(values, ['as']);
  const me = caller();
  if (!me) throw new Exit(3, 'pmchat: key is made by the harness that sends as the name; harness whoami named none');
  const name = values.as;
  let id = null;
  try {
    id = readKey(name);
  } catch (err) {
    if (!values.new || !(err instanceof Exit)) throw err;
    // --new replaces a key file that cannot be read, unless it still names another harness as its owner: that one is
    // its owner's to replace, or the user's to delete.
    let owner;
    try {
      owner = JSON.parse(readFileSync(keyFile(name), 'utf8'))?.owner;
    } catch {}
    if (typeof owner?.id === 'string' && owner.id !== me.id) {
      throw new Exit(5, `pmchat: the key for ${name} belongs to another harness (${shown(owner)}), not this one (${shown(me)})`);
    }
  }
  if (id && id.owner.id !== me.id) {
    throw new Exit(5, `pmchat: the key for ${name} belongs to another harness (${shown(id.owner)}), not this one (${shown(me)})`);
  }
  if (id && !values.new) {
    process.stdout.write(publicLine(id.key) + '\n');
    return;
  }
  const { privateKey } = generateKeyPairSync('ed25519');
  ensureHome();
  const key = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url');
  writePrivate(keyFile(name), JSON.stringify({ owner: me, key }) + '\n');
  process.stdout.write(publicLine(privateKey) + '\n');
}

async function cmdSend(args) {
  const { values, positionals } = parse(args, { as: { type: 'string' }, to: { type: 'string' } });
  names(values, ['as', 'to']);
  const text = positionals.join(' ').trim();
  if (!text) throw usage('no text');
  if (length(text) > MAX_TEXT) throw new Exit(2, `pmchat: text is ${length(text)} characters; at most ${MAX_TEXT}`);
  const { topic, key } = channel();
  const id = readKey(values.as);
  if (!id) throw new Exit(3, `pmchat: no key for ${values.as} here; if you are ${values.as}, run: pmchat key --as ${values.as}`);
  const me = caller();
  if (me?.id !== id.owner.id) {
    throw new Exit(5, `pmchat: the key for ${values.as} belongs to another harness (${shown(id.owner)}), not this one (${shown(me)})`);
  }
  const m = JSON.stringify({ from: values.as, to: values.to, text, ts: Date.now() });
  const body = seal(key, { v: 2, m, sig: sign(null, signed(topic, m), id.key).toString('base64url') });
  let res;
  try {
    res = await fetch(`${base()}/${topic}`, {
      method: 'POST', body, headers: { 'content-type': 'text/plain' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT),
    });
    await res.arrayBuffer();
  } catch (err) {
    throw new Exit(1, `pmchat: send failed (${why(err)})`);
  }
  if (!res.ok) throw new Exit(1, `pmchat: send failed (HTTP ${res.status})`);
  process.stdout.write('sent\n');
}

async function cmdRead(args) {
  const { values, positionals } = parse(args, { as: { type: 'string' }, since: { type: 'string' } });
  if (positionals.length) throw usage();
  names(values, ['as']);
  if (values.since !== undefined && !DURATION.test(values.since)) throw usage('--since takes a duration like 30m, 1h or 2d');
  const chan = channel();
  const { topic } = chan;
  const since = values.since ?? readPosition(values.as);
  if (!since) {
    ensureHome();
    savePosition(values.as, await startPosition(topic, values.as));
    return;
  }
  const handle = reader(values.as, chan, undefined, values.since !== undefined);
  try {
    const res = await fetch(`${base()}/${topic}/json?poll=1&since=${since}`, { signal: AbortSignal.timeout(READ_TIMEOUT) });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Exit(1, `pmchat: read failed (HTTP ${res.status})`);
    }
    for await (const line of lines(res.body)) handle(line);
  } catch (err) {
    throw err instanceof Exit ? err : new Exit(1, `pmchat: read failed (${why(err)})`);
  }
}

// One subscription; resolves with the reason it ended.
async function stream(url, handle) {
  const ac = new AbortController();
  let timer;
  const arm = (ms, reason) => {
    clearTimeout(timer);
    timer = setTimeout(() => ac.abort(Object.assign(new Error(reason), { pmchat: reason })), ms);
  };
  arm(CONNECT_TIMEOUT, 'connect timed out');
  try {
    const res = await fetch(url, { signal: ac.signal });
    if (!res.ok) return `HTTP ${res.status}`;
    const idle = () => arm(IDLE_TIMEOUT, 'no data');
    idle();
    for await (const line of lines(res.body, idle)) handle(line);
    return 'stream ended';
  } catch (err) {
    return why(ac.signal.aborted ? ac.signal.reason : err);
  } finally {
    clearTimeout(timer);
    ac.abort();
  }
}

async function cmdListen(args) {
  const { values, positionals } = parse(args, { as: { type: 'string' }, once: { type: 'boolean' } });
  if (positionals.length) throw usage();
  names(values, ['as']);
  const chan = channel();
  const { topic } = chan;
  const me = values.as;
  let since = readPosition(me);
  if (!since) {
    // Saved at once, so a restart before any message still resumes from here.
    ensureHome();
    since = await startPosition(topic, me);
    savePosition(me, since);
  }
  // A stop signal is handled between events, never inside one, so a message printed is also saved; then stdout drains.
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.once(sig, () => process.stdout.write('', () => process.exit(128 + constants.signals[sig])));
  }
  // --once: end at the first message printed, its position saved, so an agent runs it as a background command that
  // wakes it on that message (no tool's time limit), then starts it again; what came after is read by the next one.
  let done = false;
  const read = reader(me, chan, values.once ? () => {
    done = true;
    process.stdout.write('', () => process.exit(0));
  } : undefined);
  const handle = (line) => { if (!done) since = read(line) ?? since; };
  let delay = BACKOFF_MIN;
  for (;;) {
    const started = Date.now();
    const reason = await stream(`${base()}/${topic}/json?since=${since}`, handle);
    if (Date.now() - started >= STABLE) delay = BACKOFF_MIN;
    process.stderr.write(`pmchat: disconnected (${reason}); reconnecting in ${delay / 1000} s\n`);
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 2, BACKOFF_MAX);
  }
}

const commands = { new: cmdNew, join: cmdJoin, key: cmdKey, send: cmdSend, listen: cmdListen, read: cmdRead };

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const run = commands[cmd];
  if (!run) throw usage(cmd ? "unknown command" : "");
  await run(args);
}

main().catch((err) => {
  process.stderr.write((err instanceof Exit ? err.message : `pmchat: ${why(err)}`) + '\n');
  process.exitCode = err instanceof Exit ? err.status : 1;
});
