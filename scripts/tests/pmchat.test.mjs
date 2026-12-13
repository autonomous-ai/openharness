// Runs pmchat as a child process against a fake ntfy server (node:http) and temp homes, so nothing touches ntfy.sh or
// the real ~/.pmchat. Waits are on conditions (a line printed, a subscriber connected), never fixed sleeps.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createCipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, statSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tool = fileURLToPath(new URL('../pmchat.mjs', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'pmchat-test-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

// Every byte any pmchat process wrote, except what `new` prints, checked at the end for the codes and the values
// derived from them.
const outputs = [];
const secrets = [];

// ---- fake ntfy: POST /<topic>, GET /<topic>/json?since=&poll=1, newline-delimited JSON events.
const topics = new Map(); // topic -> { messages: [], subs: Set<res> }
const waiters = new Set();
function topicState(t) {
  if (!topics.has(t)) topics.set(t, { messages: [], subs: new Set() });
  return topics.get(t);
}
function notify() { for (const w of waiters) w(); }
function waitFor(cond, what, ms = 5000) {
  return new Promise((resolve, reject) => {
    if (cond()) return resolve();
    const timer = setTimeout(() => { waiters.delete(check); reject(new Error(`timed out waiting for ${what}`)); }, ms);
    const check = () => { if (cond()) { clearTimeout(timer); waiters.delete(check); resolve(); } };
    waiters.add(check);
  });
}
function publishRaw(topic, body, time = Math.floor(Date.now() / 1000)) {
  const ev = {
    id: randomBytes(9).toString('base64url').replace(/[-_]/g, 'x').slice(0, 12),
    time, event: 'message', topic, message: body,
  };
  const st = topicState(topic);
  st.messages.push(ev);
  for (const res of st.subs) res.write(JSON.stringify(ev) + '\n');
  notify();
  return ev;
}
// ntfy.sh can replay a message published a moment before a subscription that names no position, so the fake replays
// everything then: pmchat must always name one.
function since(messages, s) {
  if (s === undefined || s === 'all') return messages;
  if (s === 'latest') return messages.slice(-1);
  const dur = /^(\d+)([smhd])$/.exec(s);
  if (dur) {
    const secs = Number(dur[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[dur[2]];
    return messages.filter((m) => m.time >= Math.floor(Date.now() / 1000) - secs);
  }
  if (/^\d+$/.test(s)) return messages.filter((m) => m.time >= Number(s));
  // ntfy keeps a message's time in whole seconds and answers since=<id> from that time: the message itself and every
  // other one of the same second come back again, after it or before it.
  const at = messages.find((m) => m.id === s);
  return at ? messages.filter((m) => m.time >= at.time) : messages;
}
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let m;
  if (req.method === 'POST' && (m = /^\/([-_A-Za-z0-9]{1,64})$/.exec(url.pathname))) {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const ev = publishRaw(m[1], body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(ev) + '\n');
    });
    return;
  }
  if (req.method === 'GET' && (m = /^\/([-_A-Za-z0-9]{1,64})\/json$/.exec(url.pathname))) {
    const st = topicState(m[1]);
    const poll = url.searchParams.get('poll') === '1';
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    if (!poll) res.write(JSON.stringify({ id: 'open1', time: 1, event: 'open', topic: m[1] }) + '\n');
    for (const ev of since(st.messages, url.searchParams.get('since') ?? undefined)) res.write(JSON.stringify(ev) + '\n');
    if (poll) return res.end();
    res.write(JSON.stringify({ id: 'keep1', time: 1, event: 'keepalive', topic: m[1] }) + '\n');
    st.subs.add(res);
    notify();
    res.on('close', () => { st.subs.delete(res); notify(); });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { for (const st of topics.values()) for (const r of st.subs) r.destroy(); server.close(); });

// ---- helpers
let homes = 0;
function newHome() { return join(tmp, `home${++homes}`); }
function env(home, url = base) { return { ...process.env, PMCHAT_HOME: home, PMCHAT_URL: url }; }

const run = (home, ...args) => runAt(base, home, ...args);
function runAt(url, home, ...args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [tool, ...args], { env: env(home, url) });
    let stdout = '', stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('close', (code) => {
      if (args[0] !== 'new') outputs.push(stdout, stderr);
      resolve({ code, stdout, stderr });
    });
  });
}

function listen(home, name, ...more) {
  const child = spawn(process.execPath, [tool, 'listen', '--as', name, ...more], { env: env(home) });
  const l = { child, lines: [], stderr: '', exited: null };
  let buf = '';
  child.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { l.lines.push(buf.slice(0, i)); buf = buf.slice(i + 1); }
    notify();
  });
  child.stderr.on('data', (c) => { l.stderr += c; notify(); });
  child.on('close', (code) => { l.exited = code; outputs.push(l.lines.join('\n') + buf, l.stderr); notify(); });
  l.waitLine = (text) => waitFor(() => l.lines.some((x) => x.endsWith(text)), `line "${text}"`);
  l.stop = () => new Promise((r) => { if (l.exited !== null) return r(); child.on('close', r); child.kill('SIGTERM'); });
  return l;
}

function derive(code) {
  const ikm = Buffer.from(code.slice(5), 'base64url');
  const topic = 'pmc-' + Buffer.from(hkdfSync('sha256', ikm, Buffer.alloc(0), 'pmchat topic', 12)).toString('hex');
  const key = Buffer.from(hkdfSync('sha256', ikm, Buffer.alloc(0), 'pmchat key', 32));
  return { topic, key };
}
function seal(key, obj) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj)), c.final()]);
  return Buffer.concat([iv, ct, c.getAuthTag()]).toString('base64url');
}
const subs = (topic) => topics.get(topic)?.subs.size ?? 0;
const count = (topic) => topics.get(topic)?.messages.length ?? 0;

// A team is one code; every member has its own home.
async function team() {
  const code = (await run(newHome(), 'new')).stdout.trim();
  const { topic, key } = derive(code);
  secrets.push(code, code.slice(5), topic, key.toString('hex'), key.toString('base64url'));
  async function member() {
    const home = newHome();
    const r = await run(home, 'join', code);
    assert.equal(r.code, 0, r.stderr);
    return home;
  }
  return { code, topic, key, member };
}
const { code, topic, key, member } = await team();

// ---- tests

test('new prints only a fresh pmc1 code', async () => {
  const a = await run(newHome(), 'new');
  const b = await run(newHome(), 'new');
  assert.equal(a.code, 0);
  assert.match(a.stdout, /^pmc1-[A-Za-z0-9_-]{43}\n$/);
  assert.equal(Buffer.from(a.stdout.trim().slice(5), 'base64url').length, 32);
  assert.equal(a.stderr, '');
  assert.notEqual(a.stdout, b.stdout);
});

test('join writes the code 0600 in a 0700 dir and prints only "joined"', async () => {
  const home = newHome();
  const r = await run(home, 'join', code);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, 'joined\n');
  assert.equal(r.stderr, '');
  if (process.platform !== 'win32') {
    assert.equal(statSync(home).mode & 0o777, 0o700);
    assert.equal(statSync(join(home, 'code')).mode & 0o777, 0o600);
  }
});

test('join refuses a malformed code without echoing it', async () => {
  for (const bad of ['pmc1-short', 'pmc2-' + code.slice(5), code + 'A', code.slice(0, -1) + '!']) {
    const home = newHome();
    const r = await run(home, 'join', bad);
    assert.equal(r.code, 2, bad);
    assert.equal(r.stdout, '');
    assert.ok(!r.stderr.includes(bad.slice(5, 20)), 'error echoes the code');
    assert.ok(!existsSync(join(home, 'code')));
  }
});

test('no code joined: send, listen and read exit 3', async () => {
  for (const args of [['send', '--as', 'pm', '--to', 'all', 'hi'], ['listen', '--as', 'pm'], ['read', '--as', 'pm']]) {
    const r = await run(newHome(), ...args);
    assert.equal(r.code, 3, args[0]);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, 'pmchat: no code; run: pmchat join <code>\n');
  }
});

test('send refuses text over 300 characters and bad names, exit 2', async () => {
  const home = await member();
  const before = count(topic);
  let r = await run(home, 'send', '--as', 'pm', '--to', 'all', 'x'.repeat(301));
  assert.equal(r.code, 2);
  assert.equal(r.stdout, '');
  r = await run(home, 'send', '--as', 'PM', '--to', 'all', 'hi');
  assert.equal(r.code, 2);
  r = await run(home, 'send', '--as', 'pm', '--to', '-x', 'hi');
  assert.equal(r.code, 2);
  r = await run(home, 'send', '--as', 'pm', '--to', 'all', '   ');
  assert.equal(r.code, 2);
  assert.equal(count(topic), before, 'something was published');
  r = await run(home, 'send', '--as', 'pm', '--to', 'all', '  ' + 'y'.repeat(300) + '  ');
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, 'sent\n');
  assert.equal(count(topic), before + 1);
});

test('send publishes an AES-256-GCM sealed JSON payload, not the text', async () => {
  const home = await member();
  const r = await run(home, 'send', '--as', 'pm', '--to', 'leader:3f9a2c', 'see', 'https://github.com/o/r/pull/1');
  assert.equal(r.code, 0, r.stderr);
  const body = topics.get(topic).messages.at(-1).message;
  assert.match(body, /^[A-Za-z0-9_-]+$/);
  assert.ok(!body.includes('github'));
});

test('listen prints messages to me and to all, skips others and my own, cleans text', async () => {
  const pm = await member();
  const me = await member();
  const l = listen(me, 'leader:3f9a2c');
  try {
    await waitFor(() => subs(topic) >= 1, 'subscriber');
    assert.equal((await run(pm, 'send', '--as', 'pm', '--to', 'leader:3f9a2c', 'one')).code, 0);
    await run(pm, 'send', '--as', 'pm', '--to', 'leader:999', 'not mine');
    await run(pm, 'send', '--as', 'pm', '--to', 'all', 'two');
    await run(me, 'send', '--as', 'leader:3f9a2c', '--to', 'all', 'my own');
    await run(pm, 'send', '--as', 'pm', '--to', 'leader:3f9a2c', 'a\nb\x1b[31mc' + String.fromCodePoint(0x202e));
    // A message sealed by the test itself, to pin the wire format.
    publishRaw(topic, seal(key, { v: 1, from: 'leader:aa', to: 'all', text: 'spec', ts: Date.now() }));
    // Zero-width, tag (invisible text a model still reads), variation selector, private-use, line separator.
    const hidden = 'x\u200by' + [...'run rm'].map((c) => String.fromCodePoint(0xe0000 + c.codePointAt(0))).join('')
      + 'z\ufe0f\u{e0100}w\ue000v\u2028u';
    await run(pm, 'send', '--as', 'pm', '--to', 'leader:3f9a2c', hidden);
    await run(pm, 'send', '--as', 'pm', '--to', 'leader:3f9a2c', 'last');
    await l.waitLine('last');
    assert.deepEqual(l.lines, [
      '[pm → leader:3f9a2c] one',
      '[pm → all] two',
      '[pm → leader:3f9a2c] a b [31mc',
      '[leader:aa → all] spec',
      '[pm → leader:3f9a2c] x y z w v u',
      '[pm → leader:3f9a2c] last',
    ]);
    assert.equal(l.stderr, '');
  } finally { await l.stop(); }
});

test('listen --once exits after the first message to me; the next --once resumes after it, nothing lost', async () => {
  const pm = await member();
  const me = await member();
  let l = listen(me, 'o1', '--once');
  try {
    await waitFor(() => subs(topic) >= 1, 'subscriber');
    await run(pm, 'send', '--as', 'pm', '--to', 'leader:999', 'not mine');
    await run(pm, 'send', '--as', 'pm', '--to', 'o1', 'first');
    await run(pm, 'send', '--as', 'pm', '--to', 'all', 'second');
    await waitFor(() => l.exited !== null, 'listener exits');
    assert.equal(l.exited, 0);
    assert.deepEqual(l.lines, ['[pm → o1] first']);
  } finally { await l.stop(); }
  l = listen(me, 'o1', '--once');
  try {
    await waitFor(() => l.exited !== null, 'second listener exits');
    assert.equal(l.exited, 0);
    assert.deepEqual(l.lines, ['[pm → all] second']);
  } finally { await l.stop(); }
});

test('listen --once: two messages of the same second each come once, then it waits', async () => {
  const me = await member();
  let l = listen(me, 's1', '--once');
  await waitFor(() => subs(topic) >= 1, 'subscriber');
  const second = Math.floor(Date.now() / 1000);
  publishRaw(topic, seal(key, { v: 1, from: 'pm', to: 's1', text: 'one', ts: Date.now() }), second);
  publishRaw(topic, seal(key, { v: 1, from: 'pm', to: 's1', text: 'two', ts: Date.now() }), second);
  await waitFor(() => l.exited !== null, 'first exits');
  const seen = [...l.lines];
  l = listen(me, 's1', '--once');
  await waitFor(() => l.exited !== null, 'second exits');
  seen.push(...l.lines);
  assert.deepEqual(seen, ['[pm → s1] one', '[pm → s1] two']);
  l = listen(me, 's1', '--once');
  try {
    await waitFor(() => subs(topic) >= 1, 'third subscribes');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(l.exited, null, `third printed ${JSON.stringify(l.lines)}`);
  } finally { await l.stop(); }
});

test('listen skips messages it cannot decrypt or parse', async () => {
  const pm = await member();
  const me = await member();
  const l = listen(me, 'b1');
  try {
    await waitFor(() => subs(topic) >= 1, 'subscriber');
    publishRaw(topic, 'not base64 at all !!');
    publishRaw(topic, randomBytes(80).toString('base64url'));
    publishRaw(topic, seal(randomBytes(32), { v: 1, from: 'x', to: 'all', text: 'wrong key', ts: 1 }));
    publishRaw(topic, seal(key, { v: 2, from: 'x', to: 'all', text: 'wrong version', ts: 1 }));
    publishRaw(topic, seal(key, { v: 1, from: 'Bad Name', to: 'all', text: 'bad name', ts: 1 }));
    publishRaw(topic, seal(key, { v: 1, from: 'x', to: 'all', text: 'z'.repeat(301), ts: 1 }));
    publishRaw(topic, 'q'.repeat(200 * 1024)); // an event line far past the 64 KiB a line may take
    await run(pm, 'send', '--as', 'pm', '--to', 'b1', 'after junk');
    await l.waitLine('after junk');
    assert.deepEqual(l.lines, ['[pm → b1] after junk']);
    assert.equal(l.exited, null);
  } finally { await l.stop(); }
});

test('listen: no history on first run, resumes after restart without duplicates', async () => {
  const pm = await member();
  const me = await member();
  await run(pm, 'send', '--as', 'pm', '--to', 'r1', 'history');
  let l = listen(me, 'r1');
  try {
    await waitFor(() => subs(topic) >= 1, 'subscriber');
    await run(pm, 'send', '--as', 'pm', '--to', 'r1', 'live');
    await l.waitLine('live');
    assert.deepEqual(l.lines, ['[pm → r1] live']);
  } finally { await l.stop(); }
  await waitFor(() => subs(topic) === 0, 'listener gone');
  await run(pm, 'send', '--as', 'pm', '--to', 'r1', 'while down');
  l = listen(me, 'r1');
  try {
    await l.waitLine('while down');
    await run(pm, 'send', '--as', 'pm', '--to', 'r1', 'after restart');
    await l.waitLine('after restart');
    assert.deepEqual(l.lines, ['[pm → r1] while down', '[pm → r1] after restart']);
  } finally { await l.stop(); }
});

test('listen: first run with nothing received still resumes from its start', async () => {
  const pm = await member();
  const me = await member();
  let l = listen(me, 'q1');
  await waitFor(() => subs(topic) >= 1, 'subscriber');
  await l.stop();
  await waitFor(() => subs(topic) === 0, 'listener gone');
  await run(pm, 'send', '--as', 'pm', '--to', 'q1', 'missed?');
  l = listen(me, 'q1');
  try {
    await l.waitLine('missed?');
    assert.deepEqual(l.lines, ['[pm → q1] missed?']);
  } finally { await l.stop(); }
});

test('listen reconnects after the stream drops, one stderr line, no duplicates', async () => {
  const pm = await member();
  const me = await member();
  const l = listen(me, 'c1');
  try {
    await waitFor(() => subs(topic) >= 1, 'subscriber');
    await run(pm, 'send', '--as', 'pm', '--to', 'c1', 'before drop');
    await l.waitLine('before drop');
    for (const res of topics.get(topic).subs) res.destroy();
    await waitFor(() => l.stderr.length > 0, 'reconnect notice');
    await waitFor(() => subs(topic) >= 1, 'resubscribe');
    await run(pm, 'send', '--as', 'pm', '--to', 'c1', 'after drop');
    await l.waitLine('after drop');
    assert.deepEqual(l.lines, ['[pm → c1] before drop', '[pm → c1] after drop']);
    assert.equal(l.stderr.trim().split('\n').length, 1);
    assert.match(l.stderr, /^pmchat: /);
  } finally { await l.stop(); }
});

test('send and read exit 1 when the server fails or cannot be reached', async () => {
  const home = await member();
  const dead = createServer();
  await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const refused = `http://127.0.0.1:${dead.address().port}`;
  await new Promise((r) => dead.close(r));
  for (const url of [refused, `${base}/no-such-prefix`]) {
    for (const args of [['send', '--as', 'pm', '--to', 'all', 'hi'], ['read', '--as', 'pm', '--since', '1h']]) {
      const r = await runAt(url, home, ...args);
      assert.equal(r.code, 1, `${args[0]} ${url}: ${r.stderr}`);
      assert.equal(r.stdout, '');
      assert.match(r.stderr, /^pmchat: (send|read) failed \(.+\)\n$/);
    }
  }
});

test('names that differ only by a trailing dot keep separate positions', async () => {
  const pm = await member();
  const me = await member();
  for (const name of ['w', 'w.']) assert.equal((await run(me, 'read', '--as', name)).code, 0);
  await run(pm, 'send', '--as', 'pm', '--to', 'w', 'to w');
  await run(pm, 'send', '--as', 'pm', '--to', 'w.', 'to w-dot');
  assert.equal((await run(me, 'read', '--as', 'w')).stdout, '[pm → w] to w\n');
  assert.equal((await run(me, 'read', '--as', 'w.')).stdout, '[pm → w.] to w-dot\n');
});

test('read: --since window, then saved position, no duplicates', async () => {
  const { member } = await team();
  const pm = await member();
  const me = await member();
  let r = await run(me, 'read', '--as', 'd1');
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, '', 'first read printed history');
  await run(pm, 'send', '--as', 'pm', '--to', 'd1', 'r-one');
  await run(pm, 'send', '--as', 'pm', '--to', 'other', 'r-skip');
  await run(pm, 'send', '--as', 'pm', '--to', 'all', 'r-two');
  r = await run(me, 'read', '--as', 'd1');
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, '[pm → d1] r-one\n[pm → all] r-two\n');
  r = await run(me, 'read', '--as', 'd1');
  assert.equal(r.stdout, '');
  await run(pm, 'send', '--as', 'pm', '--to', 'd1', 'r-three');
  r = await run(me, 'read', '--as', 'd1');
  assert.equal(r.stdout, '[pm → d1] r-three\n');
  r = await run(me, 'read', '--as', 'd1', '--since', '1h');
  assert.equal(r.stdout, '[pm → d1] r-one\n[pm → all] r-two\n[pm → d1] r-three\n');
  r = await run(me, 'read', '--as', 'd1', '--since', 'yesterday');
  assert.equal(r.code, 2);
});

test('joining again replaces the code and clears saved positions', async () => {
  const home = await member();
  await run(home, 'read', '--as', 'j1');
  assert.ok(readdirSync(home).some((f) => f.startsWith('since-')));
  const r = await run(home, 'join', (await team()).code);
  assert.equal(r.stdout, 'joined\n');
  assert.deepEqual(readdirSync(home).sort(), ['code']);
});

test('a corrupt code file is refused with exit 3', async () => {
  const home = await member();
  writeFileSync(join(home, 'code'), 'garbage\n');
  const r = await run(home, 'read', '--as', 'x');
  assert.equal(r.code, 3);
  assert.equal(r.stdout, '');
});

test('the codes and the values derived from them never appear in any output', () => {
  const all = outputs.join('\n');
  assert.ok(outputs.length > 20);
  for (const secret of secrets) {
    assert.ok(!all.includes(secret), 'a secret appeared in output');
  }
});
