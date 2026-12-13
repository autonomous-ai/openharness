#!/usr/bin/env node
// pmchat: a shared, end-to-end encrypted doorbell for coding agents on different machines or accounts, over ntfy.
// Messages are one-line pings (normally a GitHub link); the real content lives elsewhere. Everyone holding the code
// derives the same ntfy topic and AES key from it, so the server only ever sees an opaque topic and ciphertext.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { constants, homedir } from 'node:os';
import { join } from 'node:path';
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

const USAGE = `usage: pmchat new
       pmchat join <code>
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
// ':' is legal in names but not in Windows file names, and Windows drops a trailing '.', so `a.` would be `a`'s file.
const fileName = (name) => name.replace(/[:.]/g, (c) => (c === ':' ? '%3a' : '%2e'));
const positionFile = (name) => join(home(), `since-${fileName(name)}`);
// ntfy keeps a message's time in whole seconds and answers since=<id> from that time, so the message at the position
// and every other one of its second come back on each new listen or read: the ids handled last are kept to skip them.
const seenFile = (name) => join(home(), `seen-${fileName(name)}`);
const SEEN_KEPT = 64;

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

function readSeen(name) {
  try {
    return readFileSync(seenFile(name), 'utf8').split('\n').filter((id) => POSITION.test(id));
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

// The payload, or null for anything that is not a well-formed message sealed with this key.
function open(key, body) {
  try {
    if (typeof body !== 'string' || body.length > MAX_LINE) return null;
    const raw = Buffer.from(body, 'base64url');
    if (raw.length < 12 + 16 + 2) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const plain = Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]);
    const msg = JSON.parse(plain.toString('utf8'));
    if (msg?.v !== 1 || typeof msg.from !== 'string' || typeof msg.to !== 'string') return null;
    if (!NAME.test(msg.from) || !NAME.test(msg.to) || typeof msg.text !== 'string') return null;
    const text = clean(msg.text);
    if (!text || length(text) > MAX_TEXT) return null;
    return { from: msg.from, to: msg.to, text };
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
function reader(me, key, onMine, history = false) {
  const kept = history ? [] : readSeen(me);
  const seen = new Set(kept);
  return (line) => {
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (ev?.event !== 'message' || typeof ev.id !== 'string' || !POSITION.test(ev.id) || seen.has(ev.id)) return;
    seen.add(ev.id);
    if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value);
    kept.push(ev.id);
    kept.splice(0, Math.max(0, kept.length - SEEN_KEPT));
    writePrivate(seenFile(me), kept.join('\n') + '\n');
    const msg = open(key, ev.message);
    const mine = Boolean(msg && msg.from !== me && (msg.to === me || msg.to === 'all'));
    if (mine) process.stdout.write(`[${msg.from} → ${msg.to}] ${msg.text}\n`);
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
    if (f.startsWith('since-') || f.startsWith('seen-')) rmSync(join(home(), f), { force: true });
  }
  writePrivate(join(home(), 'code'), args[0] + '\n');
  process.stdout.write('joined\n');
}

async function cmdSend(args) {
  const { values, positionals } = parse(args, { as: { type: 'string' }, to: { type: 'string' } });
  names(values, ['as', 'to']);
  const text = positionals.join(' ').trim();
  if (!text) throw usage('no text');
  if (length(text) > MAX_TEXT) throw new Exit(2, `pmchat: text is ${length(text)} characters; at most ${MAX_TEXT}`);
  const { topic, key } = channel();
  const body = seal(key, { v: 1, from: values.as, to: values.to, text, ts: Date.now() });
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
  const { topic, key } = channel();
  const since = values.since ?? readPosition(values.as);
  if (!since) {
    ensureHome();
    savePosition(values.as, await startPosition(topic, values.as));
    return;
  }
  const handle = reader(values.as, key, undefined, values.since !== undefined);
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
  const { topic, key } = channel();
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
  const read = reader(me, key, values.once ? () => {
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

const commands = { new: cmdNew, join: cmdJoin, send: cmdSend, listen: cmdListen, read: cmdRead };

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
