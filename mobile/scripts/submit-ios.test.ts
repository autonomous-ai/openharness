// Cases for submit-ios.ts: `node --test mobile/scripts/submit-ios.test.ts`.
//
// Each case runs the real script against a stand-in App Store Connect: a server on 127.0.0.1 that
// holds a store in memory, answers in Apple's JSON:API shapes (data, attributes, relationships,
// included, links.next) and checks each token's ES256 signature with a key pair made here. Nothing
// reaches Apple; every id, code and sign-in below is made up. Each case's files go into a new
// temporary folder.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { run } from './submit-ios.ts';

const KEY_ID = 'FAKEKEY123';
const ISSUER_ID = 'fake-issuer-5c1d';
const DEMO_NAME = 'reviewer@example.test';
const DEMO_PASSWORD = 'fake-pass-Kq7';
// The notes can hold sign-in details, so no part of them may be printed.
const NOTES_PHRASE = 'Sign in with the demo account';
const LIVE_NOTES = `${NOTES_PHRASE}. Enter the code 000419 when asked.`;
const NOTES = `${NOTES_PHRASE} in the fields above.\nEnter the code 000419 when the app asks.`;
const START = Date.UTC(2026, 11, 25, 8, 0, 0);

type Texts = { description: string; keywords: string; promotionalText: string; whatsNew: string };
const TEXT_KEYS = ['description', 'keywords', 'promotionalText', 'whatsNew'] as const;
const OLD: Texts = { description: 'Your agents keep working.', keywords: 'terminal,agent', promotionalText: 'Old promo.', whatsNew: 'Old news.' };
const NEW: Texts = { description: 'Check on your agents from anywhere.', keywords: 'terminal,agent,phone', promotionalText: 'New promo.', whatsNew: 'Accounts on the phone.' };
const PREPARED: Texts = { description: 'Prepared description.', keywords: 'prepared', promotionalText: 'Prepared promo.', whatsNew: 'Prepared news.' };

// Only what the script and the stand-in read of a PNG: its signature and the size and colour type
// (2 is RGB, 6 RGB with alpha) in its IHDR chunk. The tag makes each file's bytes, and so its
// checksum, its own.
function png(width: number, height: number, tag: string, colour = 2): Buffer {
  const head = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(head);
  head.writeUInt32BE(13, 8);
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  head.writeUInt8(8, 24);
  head.writeUInt8(colour, 25);
  return Buffer.concat([head, Buffer.from(tag.repeat(64))]);
}

const P67_HOME = png(1290, 2796, 'new 67 home');
const P67_CHAT = png(1290, 2796, 'new 67 chat');
const P61_HOME = png(1179, 2556, 'new 61 home');
const FOLDER = { 'APP_IPHONE_67/01-home.png': P67_HOME, 'APP_IPHONE_67/02-chat.png': P67_CHAT, 'APP_IPHONE_61/01-home.png': P61_HOME };
const OLD_67A = png(1290, 2796, 'old 67 a');
const OLD_67B = png(1290, 2796, 'old 67 b');
const OLD_65 = png(1242, 2688, 'old 65');
const OLD_61 = png(1179, 2556, 'old 61');
const PREPARED_67 = png(1290, 2796, 'prepared 67');
const PREPARED_67B = png(1290, 2796, 'prepared 67 b');

// -- the store ------------------------------------------------------------------------------------

type Version = { id: string; versionString: string; state: string; releaseType: string; buildId: string | null };
type Loc = Texts & { id: string; versionId: string; locale: string };
type Detail = {
  id: string;
  versionId: string;
  contactFirstName: string | null;
  contactLastName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  demoAccountName: string | null;
  demoAccountPassword: string | null;
  demoAccountRequired: boolean;
  notes: string | null;
};
type ShotSet = { id: string; localizationId: string; displayType: string; shotIds: string[] };
type Shot = {
  id: string;
  fileName: string;
  fileSize: number;
  checksum: string | null;
  state: string;
  width: number | null;
  height: number | null;
  file: string | null;
  parts: Record<string, string>;
};
type Build = {
  id: string;
  version: string;
  processingState: string;
  preReleaseVersionId: string;
  expired?: boolean;
  // buildAudienceType: APP_STORE_ELIGIBLE unless a case says otherwise.
  audience?: string;
  // usesNonExemptEncryption: false unless a case says otherwise; null is no answer on the build.
  encryption?: boolean | null;
};
type Submission = { id: string; state: string };
type Item = { id: string; submissionId: string; versionId: string };
type Store = {
  seq: number;
  // Whether a new version brings the review details of the one on sale along: not known of the
  // real store, so the cases try both.
  carriesReviewDetails: boolean;
  // How a to-one with nothing in it (a version's build or review details) is answered: data null,
  // or 404. Apple's docs give neither, so the cases try both.
  emptyAs: 'null' | '404';
  app: { id: string; bundleId: string };
  // Apps of the same account, listed before the app.
  otherApps: { id: string; bundleId: string }[];
  // null: the app has no availability yet, answered as `emptyAs` says.
  availability: { id: string; availableInNewTerritories: boolean } | null;
  territories: { id: string; territory: string; available: boolean }[];
  preReleaseVersions: { id: string; version: string }[];
  builds: Build[];
  versions: Version[];
  localizations: Loc[];
  reviewDetails: Detail[];
  sets: ShotSet[];
  shots: Record<string, Shot>;
  submissions: Submission[];
  items: Item[];
};

const EDITABLE = new Set(['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY']);
const DETAIL_KEYS = ['contactFirstName', 'contactLastName', 'contactPhone', 'contactEmail', 'demoAccountName', 'demoAccountPassword', 'demoAccountRequired', 'notes'] as const;

function md5(bytes: Buffer): string {
  return createHash('md5').update(bytes).digest('hex');
}

function addSet(s: Store, localizationId: string, displayType: string): ShotSet {
  const set: ShotSet = { id: `set-${++s.seq}`, localizationId, displayType, shotIds: [] };
  s.sets.push(set);
  return set;
}

function addShot(s: Store, set: ShotSet, fileName: string, bytes: Buffer): void {
  const id = `shot-${++s.seq}`;
  s.shots[id] = {
    id, fileName, fileSize: bytes.length, checksum: md5(bytes), state: 'COMPLETE',
    width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), file: bytes.toString('base64'), parts: {},
  };
  set.shotIds.push(id);
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
// 120 made-up territories, more than two pages of 50; every seventh is off.
const TERRITORIES = Array.from({ length: 120 }, (_, i) => `X${LETTERS[Math.floor(i / 26)]}${LETTERS[i % 26]}`);

// The app with 1.0.15 on sale, its review details holding notes and the demo sign-in, and builds 106
// and 107 of 1.0.16 uploaded; no 1.0.16 record yet.
function world(): Store {
  const s: Store = {
    seq: 0,
    carriesReviewDetails: true,
    emptyAs: 'null',
    app: { id: 'app-1', bundleId: 'ai.autonomous.harness.ios' },
    otherApps: [],
    availability: { id: 'availability-1', availableInNewTerritories: true },
    territories: TERRITORIES.map((t, i) => ({ id: `ta-${t}`, territory: t, available: i % 7 !== 0 })),
    preReleaseVersions: [{ id: 'prv-1015', version: '1.0.15' }, { id: 'prv-1016', version: '1.0.16' }],
    builds: [
      { id: 'build-97', version: '97', processingState: 'VALID', preReleaseVersionId: 'prv-1015' },
      { id: 'build-106', version: '106', processingState: 'VALID', preReleaseVersionId: 'prv-1016' },
      { id: 'build-107', version: '107', processingState: 'VALID', preReleaseVersionId: 'prv-1016' },
    ],
    versions: [{ id: 'ver-live', versionString: '1.0.15', state: 'READY_FOR_DISTRIBUTION', releaseType: 'MANUAL', buildId: 'build-97' }],
    localizations: [{ id: 'loc-live', versionId: 'ver-live', locale: 'en-US', ...OLD }],
    reviewDetails: [{
      id: 'rd-live', versionId: 'ver-live', contactFirstName: 'Fake', contactLastName: 'Person', contactPhone: '+10000000000',
      contactEmail: 'contact@example.test', demoAccountName: DEMO_NAME, demoAccountPassword: DEMO_PASSWORD,
      demoAccountRequired: true, notes: LIVE_NOTES,
    }],
    sets: [],
    shots: {},
    submissions: [],
    items: [],
  };
  const set67 = addSet(s, 'loc-live', 'APP_IPHONE_67');
  addShot(s, set67, 'old-67-a.png', OLD_67A);
  addShot(s, set67, 'old-67-b.png', OLD_67B);
  addShot(s, addSet(s, 'loc-live', 'APP_IPHONE_65'), 'old-65.png', OLD_65);
  addShot(s, addSet(s, 'loc-live', 'APP_IPHONE_61'), 'old-61.png', OLD_61);
  return s;
}

// A 1.0.16 record being prepared, as a person or an earlier run left it.
function prepared(s: Store): Version {
  const v: Version = { id: 'ver-1016', versionString: '1.0.16', state: 'PREPARE_FOR_SUBMISSION', releaseType: 'AFTER_APPROVAL', buildId: null };
  s.versions.push(v);
  s.localizations.push({ id: 'loc-1016', versionId: v.id, locale: 'en-US', ...PREPARED });
  addShot(s, addSet(s, 'loc-1016', 'APP_IPHONE_67'), 'prepared-67.png', PREPARED_67);
  s.reviewDetails.push({
    id: 'rd-1016', versionId: v.id, contactFirstName: 'Fake', contactLastName: 'Person', contactPhone: '+10000000000',
    contactEmail: 'contact@example.test', demoAccountName: DEMO_NAME, demoAccountPassword: DEMO_PASSWORD,
    demoAccountRequired: true, notes: 'Prepared notes.',
  });
  return v;
}

// Apple starts a new version from the one on sale: its texts and its pictures, and here, when the
// case says so, its review details without the notes.
function startFromLive(s: Store, v: Version): void {
  const live = s.versions.find((x) => x.state === 'READY_FOR_DISTRIBUTION');
  const from = live && s.localizations.find((l) => l.versionId === live.id);
  if (!from) return;
  const detail = s.reviewDetails.find((d) => d.versionId === live.id);
  if (s.carriesReviewDetails && detail) s.reviewDetails.push({ ...detail, id: `rd-${++s.seq}`, versionId: v.id, notes: null });
  const lid = `loc-${++s.seq}`;
  s.localizations.push({ ...from, id: lid, versionId: v.id, whatsNew: '' });
  for (const x of s.sets.filter((y) => y.localizationId === from.id)) {
    const copy = addSet(s, lid, x.displayType);
    for (const sid of x.shotIds) {
      const nid = `shot-${++s.seq}`;
      s.shots[nid] = { ...s.shots[sid], id: nid, parts: {} };
      copy.shotIds.push(nid);
    }
  }
}

// -- the stand-in ---------------------------------------------------------------------------------

type Entry = { method: string; host: string; path: string; api: boolean; auth: string | null; body: any };
// chunked: the body is sent with no content-length, so only reading it says how long it is.
type Reply = { status: number; body?: unknown; type?: string; unknown?: boolean; location?: string; chunked?: boolean };
type StandIn = {
  url: string;
  // Where the store's answers send a picture's bytes, and fetch them from: https, as Apple's.
  files: string;
  store: Store;
  requests: Entry[];
  violations: string[];
  unknown: string[];
  tokens: Set<string>;
  // Reads lag writes: after a write, this many reads still see the store as it was before it.
  lagLooks: number;
  lagLeft: number;
  before: Store;
  dropAnswer: ((e: Entry) => boolean) | null;
  // dropAnswer drops one answer, or every one it picks when this is set.
  keepDropping: boolean;
  // The request is served and the first answer this picks goes in place of its own.
  replaceAnswer: ((e: Entry) => Reply | null) | null;
  failOn: ((e: Entry) => Reply | null) | null;
  // Another address for the same server, put in place of its own in every next link.
  nextBase: string | null;
  failFiles: Set<string>;
  misreportSize: boolean;
  // How the store keeps a text it is sent, when a case says it changes it.
  alterText: ((text: string) => string) | null;
  beforeWrite: ((e: Entry) => void) | null;
  afterRequest: ((e: Entry) => void) | null;
  hadFinished: Set<string>;
};

async function standIn(t: TestContext, store: Store, publicKey: KeyObject, clock: { t: number }): Promise<StandIn> {
  const srv: StandIn = {
    url: '', files: '', store, requests: [], violations: [], unknown: [], tokens: new Set(), lagLooks: 0, lagLeft: 0, before: store,
    dropAnswer: null, keepDropping: false, replaceAnswer: null, failOn: null, nextBase: null, failFiles: new Set(), misreportSize: false, alterText: null, beforeWrite: null, afterRequest: null,
    hadFinished: new Set(),
  };
  const server = http.createServer((req, res) => {
    serve(srv, publicKey, clock, req, res).catch((e: unknown) => {
      srv.violations.push(`the stand-in failed: ${String(e)}`);
      res.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  srv.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  srv.files = srv.url.replace(/^http:/, 'https:');
  t.after(() => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  }));
  check(srv, null);
  return srv;
}

// The stand-in speaks plain http only: an https address on it, as the file addresses are, is fetched
// from its http one.
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => (
  realFetch(typeof input === 'string' ? input.replace(/^https:\/\/127\.0\.0\.1:/, 'http://127.0.0.1:') : input, init)
)) as typeof fetch;

async function serve(srv: StandIn, publicKey: KeyObject, clock: { t: number }, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks);
  const url = new URL(req.url ?? '/', srv.url);
  const method = req.method ?? 'GET';
  const api = /^\/v[12]\//.test(url.pathname);
  const entry: Entry = {
    method, host: req.headers.host ?? '', path: url.pathname, api, auth: req.headers.authorization ?? null,
    body: api && raw.length ? JSON.parse(raw.toString('utf8')) : null,
  };
  srv.requests.push(entry);
  let reply: Reply;
  const failed = srv.failOn?.(entry) ?? null;
  if (!api) {
    reply = failed ?? fileServer(srv, method, url, req, raw);
  } else {
    const refused = tokenProblem(srv, publicKey, clock, req.headers.authorization);
    if (refused) {
      reply = { status: 401, body: apiError('401', 'NOT_AUTHORIZED', refused) };
    } else if (failed) {
      reply = failed;
    } else if (method === 'GET') {
      const view = srv.lagLeft > 0 ? srv.before : srv.store;
      if (srv.lagLeft > 0) srv.lagLeft--;
      reply = route(srv, view, method, url, null);
    } else {
      srv.beforeWrite?.(entry);
      srv.before = structuredClone(srv.store);
      srv.lagLeft = srv.lagLooks;
      reply = route(srv, srv.store, method, url, entry.body);
    }
  }
  const replaced = srv.replaceAnswer?.(entry) ?? null;
  if (replaced) {
    srv.replaceAnswer = null;
    reply = replaced;
  }
  if (srv.dropAnswer?.(entry)) {
    // The request is served and its answer never sent, as when a connection drops mid-answer.
    if (!srv.keepDropping) srv.dropAnswer = null;
    check(srv, entry);
    req.socket.destroy();
    return;
  }
  const next = (reply.body as Page | undefined)?.links?.next;
  if (srv.nextBase && next) (reply.body as Page).links.next = next.replace(srv.url, srv.nextBase);
  if (reply.unknown) srv.unknown.push(`${method} ${url.pathname}`);
  const body = reply.body === undefined ? undefined : Buffer.isBuffer(reply.body) ? reply.body : Buffer.from(JSON.stringify(reply.body));
  res.writeHead(reply.status, {
    ...(body ? { 'content-type': reply.type ?? 'application/json' } : {}),
    ...(reply.location ? { location: reply.location } : {}),
  });
  if (reply.chunked && body) res.write(body);
  res.end(reply.chunked ? undefined : body);
  check(srv, entry);
  srv.afterRequest?.(entry);
}

// After every request: a set that once held a finished picture still holds one.
function check(srv: StandIn, e: Entry | null): void {
  const s = srv.store;
  for (const set of s.sets) {
    if (set.shotIds.some((id) => s.shots[id]?.state === 'COMPLETE')) srv.hadFinished.add(set.id);
    else if (srv.hadFinished.has(set.id)) srv.violations.push(`${set.displayType} (${set.id}) held no finished picture after ${e?.method} ${e?.path}`);
  }
}

// A picture goes only when no new one is still being processed. One reserved and never committed is
// a run's leftover, not a picture on its way; that old ones wait for every commit is a case's check.
function checkNoneUnfinished(srv: StandIn, what: string): void {
  const unfinished = Object.values(srv.store.shots).filter((x) => x.state === 'UPLOAD_COMPLETE');
  if (unfinished.length) srv.violations.push(`${what} went while ${unfinished.length} new pictures were unfinished`);
}

function tokenProblem(srv: StandIn, publicKey: KeyObject, clock: { t: number }, header: string | undefined): string | null {
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(header ?? '')?.[1];
  if (!token) return 'No bearer token.';
  const [head, claims, signature] = token.split('.');
  const h = JSON.parse(Buffer.from(head, 'base64url').toString('utf8'));
  const c = JSON.parse(Buffer.from(claims, 'base64url').toString('utf8'));
  if (h.alg !== 'ES256' || h.kid !== KEY_ID || h.typ !== 'JWT') return 'The token header is wrong.';
  const signed = verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
  if (!signed) return 'The token signature is wrong.';
  if (c.iss !== ISSUER_ID || c.aud !== 'appstoreconnect-v1') return 'The token claims are wrong.';
  const now = clock.t / 1000;
  if (!(c.exp > now) || c.iat > now || c.exp - c.iat > 20 * 60) return 'The token has expired or lives too long.';
  srv.tokens.add(token);
  return null;
}

// Apple splits an upload into parts, each PUT to its own address with the headers it names.
function operations(base: string, shot: Shot) {
  const half = Math.ceil(shot.fileSize / 2);
  return [{ offset: 0, length: half }, { offset: half, length: shot.fileSize - half }].map((part, i) => ({
    method: 'PUT', url: `${base}/upload/${shot.id}/${i}`, length: part.length, offset: part.offset,
    requestHeaders: [{ name: 'Content-Type', value: 'image/png' }],
  }));
}

// The addresses the store answers with for a picture's bytes: no token is needed, nor taken.
function fileServer(srv: StandIn, method: string, url: URL, req: IncomingMessage, raw: Buffer): Reply {
  const text = (status: number, words: string, unknown = false): Reply => ({ status, body: Buffer.from(words), type: 'text/plain', unknown });
  const upload = /^\/upload\/([^/]+)\/(\d)$/.exec(url.pathname);
  if (method === 'PUT' && upload) {
    const shot = srv.store.shots[upload[1]];
    const op = shot && operations(srv.url, shot)[Number(upload[2])];
    if (!op || raw.length !== op.length || req.headers['content-type'] !== 'image/png') return text(400, 'bad upload');
    shot.parts[String(op.offset)] = raw.toString('base64');
    return { status: 200 };
  }
  const image = /^\/image\/([^/]+)\/(\d+)x(\d+)bb\.png$/.exec(url.pathname);
  if (method === 'GET' && image) {
    const shot = srv.store.shots[image[1]];
    if (!shot?.file || Number(image[2]) !== shot.width || Number(image[3]) !== shot.height) return text(404, 'no such image');
    return { status: 200, body: Buffer.from(shot.file, 'base64'), type: 'image/png' };
  }
  return text(404, 'unknown', true);
}

// Processing ends at the first look after an upload is committed: COMPLETE at the file's size, or
// FAILED for a file the case marks, or for bytes or a checksum that don't add up.
function finish(srv: StandIn, id: string): void {
  const x = srv.store.shots[id];
  if (x?.state !== 'UPLOAD_COMPLETE') return;
  const offsets = Object.keys(x.parts).map(Number).sort((a, b) => a - b);
  const bytes = Buffer.concat(offsets.map((o) => Buffer.from(x.parts[String(o)], 'base64')));
  if (bytes.length !== x.fileSize || md5(bytes) !== x.checksum || srv.failFiles.has(x.fileName)) {
    x.state = 'FAILED';
    return;
  }
  x.state = 'COMPLETE';
  x.file = bytes.toString('base64');
  x.width = bytes.readUInt32BE(16) + (srv.misreportSize ? 2 : 0);
  x.height = bytes.readUInt32BE(20);
}

function apiError(status: string, code: string, title: string) {
  return { errors: [{ id: `error-${status}`, status, code, title, detail: 'The stand-in refused this request.' }] };
}

type Page = { data: any[]; included?: unknown[]; links: { self: string; next?: string }; meta: { paging: { total: number; limit: number } } };

function page(url: URL, all: unknown[], max: number): Page {
  const limit = Math.min(Number(url.searchParams.get('limit') ?? max), max);
  const from = Number(url.searchParams.get('cursor') ?? 0);
  const links: Page['links'] = { self: url.href };
  if (from + limit < all.length) {
    const next = new URL(url);
    next.searchParams.set('cursor', String(from + limit));
    links.next = next.href;
  }
  return { data: all.slice(from, from + limit), links, meta: { paging: { total: all.length, limit } } };
}

function route(srv: StandIn, s: Store, method: string, url: URL, body: any): Reply {
  const b = srv.url;
  const p = url.pathname;
  const q = url.searchParams;
  const includes = (name: string) => (q.get('include') ?? '').split(',').includes(name);
  const ok = (data: unknown, status = 200): Reply => ({ status, body: data });
  const one = (data: unknown, status = 200): Reply => ok({ data, links: { self: url.href } }, status);
  const conflict = (title: string): Reply => ({ status: 409, body: apiError('409', 'ENTITY_ERROR', title) });
  const missing: Reply = { status: 404, body: apiError('404', 'NOT_FOUND', 'The specified resource does not exist.') };
  const empty = (): Reply => (s.emptyAs === '404' ? missing : one(null));
  const match = (re: RegExp): string | null => re.exec(p)?.[1] ?? null;
  const rel = (name: string): string | undefined => body?.data?.relationships?.[name]?.data?.id;
  const attrs = body?.data?.attributes ?? {};
  const links = (type: string, id: string) => ({ self: `${b}/v1/${type}/${id}` });
  const shaped = (type: string, id?: string) => body?.data?.type === type && (id === undefined || body.data.id === id);

  // The deprecated appStoreState names two states its own way (AppStoreVersionState in Apple's
  // OpenAPI spec), so a script that reads it in place of appVersionState misses them.
  const storeState = (state: string) => ({ READY_FOR_DISTRIBUTION: 'READY_FOR_SALE', PROCESSING_FOR_DISTRIBUTION: 'PROCESSING_FOR_APP_STORE' } as Record<string, string>)[state] ?? state;
  const version = (v: Version) => ({
    type: 'appStoreVersions', id: v.id,
    attributes: {
      platform: 'IOS', versionString: v.versionString, appStoreState: storeState(v.state), appVersionState: v.state,
      releaseType: v.releaseType, earliestReleaseDate: null, downloadable: true, createdDate: '2026-12-01T00:00:00.000-08:00',
    },
    relationships: { build: { links: { self: `${b}/v1/appStoreVersions/${v.id}/relationships/build`, related: `${b}/v1/appStoreVersions/${v.id}/build` } } },
    links: links('appStoreVersions', v.id),
  });
  const build = (x: Build, withVersion: boolean) => ({
    type: 'builds', id: x.id,
    attributes: {
      version: x.version, uploadedDate: '2026-12-24T00:00:00.000-08:00', expirationDate: '2027-03-24T00:00:00.000-08:00',
      expired: x.expired ?? false, minOsVersion: '15.0', processingState: x.processingState,
      usesNonExemptEncryption: x.encryption === undefined ? false : x.encryption, buildAudienceType: x.audience ?? 'APP_STORE_ELIGIBLE',
    },
    relationships: {
      preReleaseVersion: withVersion
        ? { data: { type: 'preReleaseVersions', id: x.preReleaseVersionId } }
        : { links: { related: `${b}/v1/builds/${x.id}/preReleaseVersion` } },
    },
    links: links('builds', x.id),
  });
  const loc = (l: Loc) => ({
    type: 'appStoreVersionLocalizations', id: l.id,
    attributes: {
      locale: l.locale, description: l.description, keywords: l.keywords, marketingUrl: null,
      promotionalText: l.promotionalText, supportUrl: null, whatsNew: l.whatsNew,
    },
    links: links('appStoreVersionLocalizations', l.id),
  });
  const detail = (d: Detail) => ({
    type: 'appStoreReviewDetails', id: d.id,
    attributes: Object.fromEntries(DETAIL_KEYS.map((k) => [k, d[k]])),
    links: links('appStoreReviewDetails', d.id),
  });
  const set = (x: ShotSet) => ({
    type: 'appScreenshotSets', id: x.id, attributes: { screenshotDisplayType: x.displayType },
    relationships: { appScreenshots: { links: { self: `${b}/v1/appScreenshotSets/${x.id}/relationships/appScreenshots`, related: `${b}/v1/appScreenshotSets/${x.id}/appScreenshots` } } },
    links: links('appScreenshotSets', x.id),
  });
  const shot = (x: Shot) => ({
    type: 'appScreenshots', id: x.id,
    attributes: {
      fileSize: x.fileSize, fileName: x.fileName, sourceFileChecksum: x.checksum,
      imageAsset: x.width === null ? null : { templateUrl: `${srv.files}/image/${x.id}/{w}x{h}bb.{f}`, width: x.width, height: x.height },
      assetToken: `asset-${x.id}`, assetType: 'SCREENSHOT',
      uploadOperations: x.state === 'AWAITING_UPLOAD' ? operations(srv.files, x) : null,
      assetDeliveryState: {
        errors: x.state === 'FAILED' ? [{ code: 'IMAGE_TOOL_FAILURE', description: 'The image could not be processed.' }] : [],
        warnings: [], state: x.state,
      },
    },
    links: links('appScreenshots', x.id),
  });
  const submission = (x: Submission) => ({
    type: 'reviewSubmissions', id: x.id, attributes: { platform: 'IOS', submittedDate: null, state: x.state },
    relationships: { items: { links: { related: `${b}/v1/reviewSubmissions/${x.id}/items` } } },
    links: links('reviewSubmissions', x.id),
  });
  const item = (x: Item, withVersion: boolean) => ({
    type: 'reviewSubmissionItems', id: x.id, attributes: { state: 'READY_FOR_REVIEW' },
    relationships: {
      appStoreVersion: withVersion
        ? { data: { type: 'appStoreVersions', id: x.versionId } }
        : { links: { related: `${b}/v1/reviewSubmissionItems/${x.id}/appStoreVersion` } },
    },
    links: links('reviewSubmissionItems', x.id),
  });
  let id: string | null;
  // Apple's docs don't say whether filter[bundleId] or a build's filter[version] match exactly, so
  // the stand-in takes the looser reading: by prefix.
  const starts = (value: string, name: string) => value.startsWith(q.get(name) ?? '');

  if (method === 'GET') {
    if (p === '/v1/apps') {
      const apps = [...s.otherApps, s.app].filter((a) => starts(a.bundleId, 'filter[bundleId]'));
      return ok(page(url, apps.map((a) => ({ type: 'apps', id: a.id, attributes: { bundleId: a.bundleId, name: 'Tim', primaryLocale: 'en-US', sku: 'fake-sku' }, links: links('apps', a.id) })), 200));
    }
    if (match(/^\/v1\/apps\/([^/]+)\/appAvailabilityV2$/) === s.app.id) {
      if (!s.availability) return empty();
      return one({
        type: 'appAvailabilities', id: s.availability.id,
        attributes: { availableInNewTerritories: s.availability.availableInNewTerritories },
        relationships: { territoryAvailabilities: { links: { related: `${b}/v2/appAvailabilities/${s.availability.id}/territoryAvailabilities` } } },
        links: { self: `${b}/v2/appAvailabilities/${s.availability.id}` },
      });
    }
    if (match(/^\/v2\/appAvailabilities\/([^/]+)\/territoryAvailabilities$/) === s.availability?.id) {
      const withTerritory = includes('territory');
      const out = page(url, s.territories.map((x) => ({
        type: 'territoryAvailabilities', id: x.id,
        attributes: { available: x.available, releaseDate: null, preOrderEnabled: false, contentStatuses: [x.available ? 'AVAILABLE' : 'CANNOT_SELL'] },
        relationships: { territory: withTerritory ? { data: { type: 'territories', id: x.territory } } : { links: { related: `${b}/v1/territoryAvailabilities/${x.id}/territory` } } },
      })), 50);
      if (withTerritory) out.included = out.data.map((x) => ({ type: 'territories', id: x.relationships.territory.data.id, attributes: { currency: 'USD' } }));
      return ok(out);
    }
    if (p === '/v1/builds') {
      const list = s.builds.filter((x) => q.get('filter[app]') === s.app.id && starts(x.version, 'filter[version]'));
      const withVersion = includes('preReleaseVersion');
      const out = page(url, list.map((x) => build(x, withVersion)), 200);
      if (withVersion) {
        out.included = [...new Set(list.map((x) => x.preReleaseVersionId))].map((pid) => ({
          type: 'preReleaseVersions', id: pid, attributes: { version: s.preReleaseVersions.find((v) => v.id === pid)?.version, platform: 'IOS' },
        }));
      }
      return ok(out);
    }
    if (match(/^\/v1\/apps\/([^/]+)\/appStoreVersions$/) === s.app.id) {
      return ok(page(url, s.versions.filter(() => (q.get('filter[platform]') ?? 'IOS') === 'IOS').map(version), 200));
    }
    if ((id = match(/^\/v1\/appStoreVersions\/([^/]+)$/))) {
      const v = s.versions.find((x) => x.id === id);
      return v ? one(version(v)) : missing;
    }
    if ((id = match(/^\/v1\/appStoreVersions\/([^/]+)\/build$/))) {
      const v = s.versions.find((x) => x.id === id);
      if (!v) return missing;
      const x = s.builds.find((y) => y.id === v.buildId);
      return x ? one(build(x, false)) : empty();
    }
    if ((id = match(/^\/v1\/appStoreVersions\/([^/]+)\/appStoreVersionLocalizations$/))) {
      const vid = id;
      return ok(page(url, s.localizations.filter((l) => l.versionId === vid).map(loc), 200));
    }
    if ((id = match(/^\/v1\/appStoreVersions\/([^/]+)\/appStoreReviewDetail$/))) {
      const vid = id;
      const d = s.reviewDetails.find((x) => x.versionId === vid);
      return d ? one(detail(d)) : empty();
    }
    if ((id = match(/^\/v1\/appStoreVersionLocalizations\/([^/]+)\/appScreenshotSets$/))) {
      const lid = id;
      return ok(page(url, s.sets.filter((x) => x.localizationId === lid).map(set), 200));
    }
    if ((id = match(/^\/v1\/appScreenshotSets\/([^/]+)\/appScreenshots$/))) {
      const x = s.sets.find((y) => y.id === id);
      return x ? ok(page(url, x.shotIds.map((sid) => shot(s.shots[sid])), 200)) : missing;
    }
    if ((id = match(/^\/v1\/appScreenshots\/([^/]+)$/))) {
      finish(srv, id);
      const x = s.shots[id];
      return x ? one(shot(x)) : missing;
    }
    if (p === '/v1/reviewSubmissions') {
      const states = q.get('filter[state]')?.split(',');
      const list = s.submissions.filter((x) => q.get('filter[app]') === s.app.id && (!states || states.includes(x.state)));
      return ok(page(url, list.map(submission), 200));
    }
    if ((id = match(/^\/v1\/reviewSubmissions\/([^/]+)\/items$/))) {
      const sid = id;
      const withVersion = includes('appStoreVersion');
      return ok(page(url, s.items.filter((x) => x.submissionId === sid).map((x) => item(x, withVersion)), 200));
    }
    return { ...missing, unknown: true };
  }

  if (method === 'POST' && p === '/v1/appStoreVersions') {
    if (!shaped('appStoreVersions') || rel('app') !== s.app.id || attrs.platform !== 'IOS') return conflict('Not an app store version of this app.');
    if (s.versions.some((v) => EDITABLE.has(v.state))) return conflict('A version is already being prepared.');
    if (s.versions.some((v) => v.versionString === attrs.versionString)) return conflict('That version string is taken.');
    const v: Version = { id: `ver-${++s.seq}`, versionString: attrs.versionString, state: 'PREPARE_FOR_SUBMISSION', releaseType: attrs.releaseType ?? 'AFTER_APPROVAL', buildId: null };
    s.versions.push(v);
    startFromLive(s, v);
    return one(version(v), 201);
  }
  if (method === 'PATCH' && (id = match(/^\/v1\/appStoreVersions\/([^/]+)$/))) {
    const v = s.versions.find((x) => x.id === id);
    if (!v) return missing;
    if (!shaped('appStoreVersions', id)) return conflict('The request names another resource.');
    if (!EDITABLE.has(v.state)) return conflict('This version can no longer be edited.');
    if ('versionString' in attrs) v.versionString = attrs.versionString;
    if ('releaseType' in attrs) v.releaseType = attrs.releaseType;
    return one(version(v));
  }
  if (method === 'PATCH' && (id = match(/^\/v1\/appStoreVersions\/([^/]+)\/relationships\/build$/))) {
    const v = s.versions.find((x) => x.id === id);
    const x = s.builds.find((y) => shaped('builds') && y.id === body.data.id);
    if (!v || !x) return conflict('No such version or build.');
    v.buildId = x.id;
    return { status: 204 };
  }
  if (method === 'PATCH' && (id = match(/^\/v1\/appStoreVersionLocalizations\/([^/]+)$/))) {
    const l = s.localizations.find((x) => x.id === id);
    if (!l) return missing;
    if (!shaped('appStoreVersionLocalizations', id)) return conflict('The request names another resource.');
    for (const k of TEXT_KEYS) if (k in attrs) l[k] = srv.alterText ? srv.alterText(attrs[k]) : attrs[k];
    return one(loc(l));
  }
  if (method === 'PATCH' && (id = match(/^\/v1\/appStoreReviewDetails\/([^/]+)$/))) {
    const d = s.reviewDetails.find((x) => x.id === id);
    if (!d) return missing;
    if (!shaped('appStoreReviewDetails', id)) return conflict('The request names another resource.');
    if ('demoAccountName' in attrs || 'demoAccountPassword' in attrs) srv.violations.push('the demo sign-in was written');
    for (const k of DETAIL_KEYS) if (k in attrs) (d as Record<string, unknown>)[k] = attrs[k];
    return one(detail(d));
  }
  if (method === 'POST' && p === '/v1/appScreenshotSets') {
    const lid = rel('appStoreVersionLocalization');
    if (!shaped('appScreenshotSets') || !lid || !s.localizations.some((l) => l.id === lid)) return conflict('Not a set of a localization.');
    if (s.sets.some((x) => x.localizationId === lid && x.displayType === attrs.screenshotDisplayType)) return conflict('That display type already has a set.');
    return one(set(addSet(s, lid, attrs.screenshotDisplayType)), 201);
  }
  if (method === 'DELETE' && (id = match(/^\/v1\/appScreenshotSets\/([^/]+)$/))) {
    const x = s.sets.find((y) => y.id === id);
    if (!x) return missing;
    checkNoneUnfinished(srv, `the ${x.displayType} set`);
    for (const sid of x.shotIds) delete s.shots[sid];
    s.sets.splice(s.sets.indexOf(x), 1);
    return { status: 204 };
  }
  if (method === 'PATCH' && (id = match(/^\/v1\/appScreenshotSets\/([^/]+)\/relationships\/appScreenshots$/))) {
    const x = s.sets.find((y) => y.id === id);
    const ids: string[] = Array.isArray(body?.data) ? body.data.map((d: { id: string }) => d.id) : [];
    if (!x || [...ids].sort().join() !== [...x.shotIds].sort().join()) return conflict('The order must name every picture of the set.');
    x.shotIds = ids;
    return { status: 204 };
  }
  if (method === 'POST' && p === '/v1/appScreenshots') {
    const x = s.sets.find((y) => y.id === rel('appScreenshotSet'));
    if (!shaped('appScreenshots') || !x || typeof attrs.fileName !== 'string' || !(attrs.fileSize > 0)) return conflict('Not a picture of a set.');
    if (x.shotIds.length >= 10) return conflict('A set holds at most 10 pictures.');
    const sid = `shot-${++s.seq}`;
    s.shots[sid] = { id: sid, fileName: attrs.fileName, fileSize: attrs.fileSize, checksum: null, state: 'AWAITING_UPLOAD', width: null, height: null, file: null, parts: {} };
    x.shotIds.push(sid);
    return one(shot(s.shots[sid]), 201);
  }
  if (method === 'PATCH' && (id = match(/^\/v1\/appScreenshots\/([^/]+)$/))) {
    const x = s.shots[id];
    if (!x) return missing;
    if (!shaped('appScreenshots', id)) return conflict('The request names another resource.');
    if (attrs.uploaded === true && x.state === 'AWAITING_UPLOAD') {
      x.checksum = attrs.sourceFileChecksum ?? null;
      x.state = 'UPLOAD_COMPLETE';
    }
    return one(shot(x));
  }
  if (method === 'DELETE' && (id = match(/^\/v1\/appScreenshots\/([^/]+)$/))) {
    const sid = id;
    if (!s.shots[sid]) return missing;
    checkNoneUnfinished(srv, `picture ${s.shots[sid].fileName}`);
    for (const y of s.sets) y.shotIds = y.shotIds.filter((x) => x !== sid);
    delete s.shots[sid];
    return { status: 204 };
  }
  if (method === 'POST' && p === '/v1/reviewSubmissions') {
    if (!shaped('reviewSubmissions') || attrs.platform !== 'IOS' || rel('app') !== s.app.id) return conflict('Not a submission of this app.');
    if (s.submissions.some((x) => x.state === 'READY_FOR_REVIEW')) return conflict('A submission is already open.');
    const x: Submission = { id: `sub-${++s.seq}`, state: 'READY_FOR_REVIEW' };
    s.submissions.push(x);
    return one(submission(x), 201);
  }
  if (method === 'POST' && p === '/v1/reviewSubmissionItems') {
    const sub = s.submissions.find((x) => x.id === rel('reviewSubmission'));
    const v = s.versions.find((x) => x.id === rel('appStoreVersion'));
    if (!shaped('reviewSubmissionItems') || !sub || !v || sub.state !== 'READY_FOR_REVIEW') return conflict('Not an item of an open submission.');
    if (s.items.some((x) => x.submissionId === sub.id && x.versionId === v.id)) return conflict('The version is already in the submission.');
    const x: Item = { id: `item-${++s.seq}`, submissionId: sub.id, versionId: v.id };
    s.items.push(x);
    // A version in a draft submission reads Ready for Review: "indicated that you intend to submit
    // it for review, but haven't submitted it yet" (App Store Connect Help, app statuses).
    v.state = 'READY_FOR_REVIEW';
    return one(item(x, false), 201);
  }
  if (method === 'PATCH' && (id = match(/^\/v1\/reviewSubmissions\/([^/]+)$/))) {
    const sub = s.submissions.find((x) => x.id === id);
    if (!sub) return missing;
    if (!shaped('reviewSubmissions', id)) return conflict('The request names another resource.');
    if (attrs.canceled) srv.violations.push('a review submission was cancelled');
    if (attrs.submitted === true) {
      const versions = s.items.filter((x) => x.submissionId === sub.id).map((x) => s.versions.find((v) => v.id === x.versionId));
      if (!versions.length || versions.some((v) => !v?.buildId)) return conflict('The submission is not complete.');
      sub.state = 'WAITING_FOR_REVIEW';
      for (const v of versions) if (v) v.state = 'WAITING_FOR_REVIEW';
    }
    return one(submission(sub));
  }
  return { ...missing, unknown: true };
}

// -- running the script ---------------------------------------------------------------------------

type Rig = { srv: StandIn; store: Store; work: string; home: string; keyPath: string; countries: string; texts: string; pictures: string; clock: { t: number } };

function writeFolder(dir: string, files: Record<string, string | Buffer>): string {
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

async function rig(t: TestContext, edit: (s: Store) => unknown = () => {}): Promise<Rig> {
  const work = mkdtempSync(path.join(tmpdir(), 'submit-ios-'));
  const home = path.join(work, 'home');
  writeFolder(path.join(home, '.appstoreconnect'), { 'harness-release.env': `ASC_KEY_ID=${KEY_ID}\nexport ASC_ISSUER_ID="${ISSUER_ID}"\n` });
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const keyPath = path.join(work, `AuthKey_${KEY_ID}.p8`);
  writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  chmodSync(keyPath, 0o600);
  const store = world();
  edit(store);
  const clock = { t: START };
  const srv = await standIn(t, store, publicKey, clock);
  const countries = path.join(work, 'countries.txt');
  writeFileSync(countries, `# territory, on sale\n\n${store.territories.map((x) => `${x.territory} ${x.available}`).join('\n')}\n`);
  const texts = writeFolder(path.join(work, 'texts'), {
    'description.txt': `${NEW.description}\n`, 'keywords.txt': `${NEW.keywords}\n`, 'promotional.txt': `${NEW.promotionalText}\n`,
    'whats-new.txt': `${NEW.whatsNew}\n`, 'notes.txt': `${NOTES}\n`,
  });
  const pictures = writeFolder(path.join(work, 'pictures'), FOLDER);
  return { srv, store, work, home, keyPath, countries, texts, pictures, clock };
}

function args(r: Rig, ...extra: string[]): string[] {
  return ['--version', '1.0.16', '--build', '106', '--countries', r.countries, '--key', r.keyPath, '--texts', r.texts, '--pictures', r.pictures, ...extra];
}

type Result = { code: number; out: string; reqs: Entry[]; writes: Entry[] };

// Runs the script once and holds it to what every run owes, whatever it did: an exit code and no
// throw; no secret in what it prints; the token sent to the store only; nothing asked of the store
// that Apple doesn't have; and the stand-in's own checks (no set ever empty, nothing cancelled, the
// demo sign-in never written) clean.
async function go(r: Rig, argv: string[], env: Record<string, string> = {}): Promise<Result> {
  const lines: string[] = [];
  const from = r.srv.requests.length;
  let code: number;
  try {
    code = await run(argv, {
      baseUrl: r.srv.url, home: r.home, env, log: (line: string) => { lines.push(line); }, now: () => r.clock.t,
      wait: { intervalMs: 1, limitMs: 40 },
    });
  } catch (e) {
    lines.push(String((e as Error)?.stack ?? e));
    code = -1;
  }
  const out = lines.join('\n');
  const reqs = r.srv.requests.slice(from);
  assert.notEqual(code, -1, `run() threw:\n${out}`);
  for (const secret of [DEMO_NAME, DEMO_PASSWORD, KEY_ID, ISSUER_ID, NOTES_PHRASE, ...r.srv.tokens]) {
    assert.ok(!out.includes(secret), `the output holds a secret (${secret.slice(0, 12)}):\n${out}`);
  }
  assert.deepEqual(r.srv.unknown, [], 'asked the stand-in for something Apple does not have');
  assert.deepEqual(reqs.filter((q) => !q.api && q.auth !== null).map((q) => q.path), [], 'the token went to a file address');
  assert.deepEqual(r.srv.violations, []);
  return { code, out, reqs, writes: reqs.filter((q) => q.method !== 'GET') };
}

function record(s: Store): Version | undefined {
  return s.versions.find((v) => v.versionString === '1.0.16');
}

function textsOf(s: Store, v: Version): Texts {
  const l = s.localizations.find((x) => x.versionId === v.id && x.locale === 'en-US');
  assert.ok(l, 'no en-US texts');
  return { description: l.description, keywords: l.keywords, promotionalText: l.promotionalText, whatsNew: l.whatsNew };
}

function picturesOf(s: Store, v: Version): Record<string, (string | null)[]> {
  const l = s.localizations.find((x) => x.versionId === v.id && x.locale === 'en-US');
  assert.ok(l, 'no en-US texts');
  return Object.fromEntries(s.sets.filter((x) => x.localizationId === l.id).map((x) => [x.displayType, x.shotIds.map((id) => s.shots[id].checksum)]));
}

function count(res: Result, method: string, p: string | RegExp): number {
  return res.reqs.filter((q) => q.method === method && (typeof p === 'string' ? q.path === p : p.test(q.path))).length;
}

// -- the cases ------------------------------------------------------------------------------------

test('--help says how to run it and asks the store nothing', async (t) => {
  const r = await rig(t);
  const res = await go(r, ['--help']);
  assert.equal(res.code, 0);
  assert.match(res.out, /--release-when-approved/);
  assert.equal(res.reqs.length, 0);
});

test('a dry run only reads, and shows each text beside the one that stands; of the notes only their length', async (t) => {
  const r = await rig(t, prepared);
  const res = await go(r, args(r, '--dry-run', '--submit'));
  assert.equal(res.code, 0, res.out);
  assert.ok(res.reqs.some((q) => q.api));
  assert.deepEqual(res.reqs.filter((q) => q.method !== 'GET').map((q) => `${q.method} ${q.path}`), []);
  for (const k of TEXT_KEYS) assert.ok(res.out.includes(PREPARED[k]) && res.out.includes(NEW[k]), `${k}:\n${res.out}`);
  assert.ok(res.out.includes(`notes: ${NOTES.length} of 4000 bytes`), res.out);
  assert.equal(record(r.store)?.releaseType, 'AFTER_APPROVAL');
});

test("a dry run saves the store's state too, its pictures fetched, a copy on this computer only, and says where", async (t) => {
  const r = await rig(t);
  const res = await go(r, args(r, '--dry-run'));
  assert.equal(res.code, 0, res.out);
  assert.deepEqual(res.writes.map((q) => `${q.method} ${q.path}`), []);
  const dir = path.join(r.home, '.appstoreconnect', 'saved', '1.0.16-20261225T080000Z');
  assert.ok(res.out.includes(`4 saved, a copy on this computer only; the store is unchanged: ${dir}`), res.out);
  const state = JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8'));
  assert.deepEqual(state.texts, OLD);
  assert.deepEqual(readFileSync(path.join(dir, 'APP_IPHONE_65', '01-old-65.png')), OLD_65);
  assert.equal(count(res, 'GET', /^\/image\//), 4);
});

test('countries that differ from the file stop the run before any write, saying whether later countries stay on', async (t) => {
  const r = await rig(t);
  // XEG, on the third page, goes off in the store after the file was written.
  r.store.territories[110].available = false;
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 1 countries: .*XEG/);
  assert.match(res.out, /later countries stay on: yes/);
  assert.equal(res.writes.length, 0);
});

test('a build that is missing is refused, never the newest', async (t) => {
  const r = await rig(t);
  const res = await go(r, args(r).map((a) => (a === '106' ? '105' : a)));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 2 build: .*105/);
  assert.equal(res.writes.length, 0);
});

test('a build that is not VALID is refused', async (t) => {
  const r = await rig(t, (s) => { s.builds[1].processingState = 'PROCESSING'; });
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 2 build: .*PROCESSING/);
  assert.equal(res.writes.length, 0);
});

test('a build that has expired or is for internal testing only is refused; whether it carries the export answer is said', async (t) => {
  for (const [edit, why] of [
    [(b: Build) => { b.expired = true; }, /stopped at 2 build: build 106 has expired/],
    [(b: Build) => { b.audience = 'INTERNAL_ONLY'; }, /stopped at 2 build: build 106 is for internal testing only/],
  ] as const) {
    const r = await rig(t, (s) => edit(s.builds[1]));
    const res = await go(r, args(r, '--dry-run'));
    assert.equal(res.code, 1, res.out);
    assert.match(res.out, why);
  }
  for (const [encryption, said] of [[false, 'no non-exempt encryption'], [true, 'non-exempt encryption'], [null, 'none on the build']] as const) {
    const r = await rig(t, (s) => { s.builds[1].encryption = encryption; });
    const res = await go(r, args(r, '--dry-run'));
    assert.equal(res.code, 0, res.out);
    assert.match(res.out, new RegExp(`2 build: 106 of 1\\.0\\.16, VALID; export answer: ${said}\n`));
  }
});

test('a build of another version is refused', async (t) => {
  const r = await rig(t, (s) => { s.builds[1].preReleaseVersionId = 'prv-1015'; });
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 2 build: .*1\.0\.15/);
  assert.equal(res.writes.length, 0);
});

test('a version waiting for review, in review or waiting for its release stops the run; nothing is cancelled or released', async (t) => {
  for (const state of ['WAITING_FOR_REVIEW', 'IN_REVIEW', 'PENDING_DEVELOPER_RELEASE']) {
    const r = await rig(t, (s) => { prepared(s).state = state; });
    const res = await go(r, args(r, '--submit'));
    assert.equal(res.code, 1, `${state}:\n${res.out}`);
    assert.match(res.out, new RegExp(`stopped at 3 in flight: .*${state}`));
    assert.equal(res.writes.length, 0);
    assert.equal(record(r.store)?.state, state);
  }
});

test('another version in any state that is with Apple or waits for its release stops the run, and is left as it is', async (t) => {
  const states = ['READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'WAITING_FOR_EXPORT_COMPLIANCE', 'ACCEPTED', 'PENDING_APPLE_RELEASE', 'PENDING_DEVELOPER_RELEASE', 'PROCESSING_FOR_DISTRIBUTION'];
  for (const state of states) {
    const r = await rig(t, (s) => { s.versions.push({ id: 'ver-other', versionString: '1.0.20', state, releaseType: 'MANUAL', buildId: 'build-107' }); });
    const res = await go(r, args(r, '--submit'));
    assert.equal(res.code, 1, `${state}:\n${res.out}`);
    assert.match(res.out, new RegExp(`stopped at 3 in flight: 1\\.0\\.20 is ${state}`));
    assert.equal(res.writes.length, 0);
  }
});

test('an open review submission in any open state, holding another version, stops the run', async (t) => {
  for (const state of ['READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'UNRESOLVED_ISSUES', 'CANCELING', 'COMPLETING']) {
    const r = await rig(t, (s) => {
      s.submissions.push({ id: 'sub-other', state });
      s.items.push({ id: 'item-other', submissionId: 'sub-other', versionId: 'ver-live' });
    });
    const res = await go(r, args(r, '--submit'));
    assert.equal(res.code, 1, `${state}:\n${res.out}`);
    assert.match(res.out, new RegExp(`stopped at 3 in flight: an open review submission \\(${state}\\) holds 1\\.0\\.15`));
    assert.equal(res.writes.length, 0);
  }
});

test('an open review submission holding another version stops the run, and is left as it is', async (t) => {
  const r = await rig(t, (s) => {
    prepared(s);
    s.submissions.push({ id: 'sub-other', state: 'READY_FOR_REVIEW' });
    s.items.push({ id: 'item-other', submissionId: 'sub-other', versionId: 'ver-live' });
  });
  const res = await go(r, args(r, '--submit'));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 3 in flight/);
  assert.equal(res.writes.length, 0);
  assert.equal(r.store.submissions[0].state, 'READY_FOR_REVIEW');
});

test('what stands is saved before the first write: the record, its locale, build, texts, release choice, pictures and their order; no notes, no secret', async (t) => {
  const r = await rig(t, (s) => {
    prepared(s).buildId = 'build-107';
    const set = s.sets.find((x) => x.localizationId === 'loc-1016');
    assert.ok(set);
    addShot(s, set, 'prepared-67-b.png', PREPARED_67B);
  });
  const saved = path.join(r.home, '.appstoreconnect', 'saved');
  let savedFirst: boolean | null = null;
  r.srv.beforeWrite = () => {
    savedFirst ??= existsSync(saved) && readdirSync(saved).some((d) => existsSync(path.join(saved, d, 'state.json')));
  };
  const res = await go(r, args(r));
  assert.equal(res.code, 0, res.out);
  assert.equal(savedFirst, true);
  assert.deepEqual(readdirSync(saved), ['1.0.16-20261225T080000Z']);
  const dir = path.join(saved, '1.0.16-20261225T080000Z');
  const text = readFileSync(path.join(dir, 'state.json'), 'utf8');
  const state = JSON.parse(text);
  assert.deepEqual([state.id, state.version, state.locale, state.build], ['ver-1016', '1.0.16', 'en-US', '107']);
  assert.deepEqual(state.texts, PREPARED);
  assert.equal(state.releaseType, 'AFTER_APPROVAL');
  assert.match(res.out, /\n4 saved: not the notes: copy them on the website first to keep them\n/);
  assert.deepEqual(state.pictures, { APP_IPHONE_67: ['APP_IPHONE_67/01-prepared-67.png', 'APP_IPHONE_67/02-prepared-67-b.png'] });
  assert.deepEqual(readFileSync(path.join(dir, 'APP_IPHONE_67', '01-prepared-67.png')), PREPARED_67);
  assert.deepEqual(readFileSync(path.join(dir, 'APP_IPHONE_67', '02-prepared-67-b.png')), PREPARED_67B);
  assert.match(state.notes, /not saved/);
  // Only its owner can read what was saved.
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(path.join(dir, 'APP_IPHONE_67')).mode & 0o777, 0o700);
  assert.equal(statSync(path.join(dir, 'state.json')).mode & 0o777, 0o600);
  assert.equal(statSync(path.join(dir, 'APP_IPHONE_67', '01-prepared-67.png')).mode & 0o777, 0o600);
  for (const secret of [DEMO_NAME, DEMO_PASSWORD, KEY_ID, ISSUER_ID, NOTES_PHRASE, ...r.srv.tokens]) {
    assert.ok(!text.includes(secret), `the saved state holds a secret (${secret.slice(0, 12)})`);
  }
});

test('a new record is made with all the run asks for; a second run finds every step done and writes nothing', async (t) => {
  const r = await rig(t);
  const first = await go(r, args(r));
  assert.equal(first.code, 0, first.out);
  const v = record(r.store);
  assert.ok(v);
  assert.equal(v.state, 'PREPARE_FOR_SUBMISSION');
  assert.equal(v.releaseType, 'MANUAL');
  assert.equal(v.buildId, 'build-106');
  assert.deepEqual(textsOf(r.store, v), NEW);
  assert.deepEqual(picturesOf(r.store, v), { APP_IPHONE_67: [md5(P67_HOME), md5(P67_CHAT)], APP_IPHONE_61: [md5(P61_HOME)] });
  // notes.txt goes whole, as it is; the demo sign-in the record brought along is left alone.
  const sent = first.reqs.filter((q) => q.path.startsWith('/v1/appStoreReviewDetails'));
  assert.deepEqual(sent.map((q) => `${q.method} ${JSON.stringify(q.body.data.attributes)}`), [`PATCH ${JSON.stringify({ notes: NOTES })}`]);
  const d = r.store.reviewDetails.find((x) => x.versionId === v.id);
  assert.deepEqual([d?.notes, d?.demoAccountName, d?.demoAccountPassword], [NOTES, DEMO_NAME, DEMO_PASSWORD]);
  r.clock.t += 60_000;
  const second = await go(r, args(r));
  assert.equal(second.code, 0, second.out);
  assert.deepEqual(second.writes.map((q) => `${q.method} ${q.path}`), []);
});

test('a record being prepared under another number is renamed to the version, not made anew', async (t) => {
  const r = await rig(t, (s) => { prepared(s).versionString = '1.0.17'; });
  const res = await go(r, args(r));
  assert.equal(res.code, 0, res.out);
  assert.equal(record(r.store)?.id, 'ver-1016');
  assert.equal(count(res, 'POST', '/v1/appStoreVersions'), 0);
});

test('the release choice is MANUAL unless --release-when-approved is given in that run', async (t) => {
  const r = await rig(t);
  const approved = await go(r, args(r, '--release-when-approved'));
  assert.equal(approved.code, 0, approved.out);
  assert.equal(record(r.store)?.releaseType, 'AFTER_APPROVAL');
  r.clock.t += 60_000;
  const manual = await go(r, args(r));
  assert.equal(manual.code, 0, manual.out);
  assert.equal(record(r.store)?.releaseType, 'MANUAL');
});

test('a text whose file is missing stays as it stands, and is named; a given one is written and read back', async (t) => {
  const r = await rig(t, prepared);
  const texts = writeFolder(path.join(r.work, 'only-description'), { 'description.txt': 'Only this changes.\n' });
  // The store shows each write two looks late: the read-back has to wait for it.
  r.srv.lagLooks = 2;
  const res = await go(r, ['--version', '1.0.16', '--build', '106', '--countries', r.countries, '--key', r.keyPath, '--texts', texts]);
  assert.equal(res.code, 0, res.out);
  for (const k of ['keywords', 'promotionalText', 'whatsNew']) assert.match(res.out, new RegExp(`8 texts: ${k}: no file, stays`));
  const v = record(r.store);
  assert.ok(v);
  assert.deepEqual(textsOf(r.store, v), { ...PREPARED, description: 'Only this changes.' });
  const sent = res.reqs.filter((q) => q.method === 'PATCH' && q.path.startsWith('/v1/appStoreVersionLocalizations/'));
  assert.deepEqual(sent.map((q) => Object.keys(q.body.data.attributes)), [['description']]);
});

test('a picture of a size no display type takes is refused before any upload', async (t) => {
  const r = await rig(t);
  writeFileSync(path.join(r.pictures, 'APP_IPHONE_67', '03-odd.png'), png(1284, 2778, 'odd size'));
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 9 pictures: .*03-odd\.png/);
  assert.equal(res.writes.length, 0);
});

test('pictures: the new go in and read COMPLETE before any old one goes, no set is ever empty, and the set the folder does not hold goes last', async (t) => {
  const r = await rig(t);
  const res = await go(r, args(r));
  assert.equal(res.code, 0, res.out);
  const v = record(r.store);
  assert.ok(v);
  assert.deepEqual(picturesOf(r.store, v), { APP_IPHONE_67: [md5(P67_HOME), md5(P67_CHAT)], APP_IPHONE_61: [md5(P61_HOME)] });
  // The 61 set stays and is filled anew; it is never removed and made again.
  assert.equal(count(res, 'POST', '/v1/appScreenshotSets'), 0);
  const at = (pick: (q: Entry) => boolean) => res.reqs.flatMap((q, i) => (pick(q) ? [i] : []));
  const commits = at((q) => q.method === 'PATCH' && /^\/v1\/appScreenshots\/[^/]+$/.test(q.path));
  const removals = at((q) => q.method === 'DELETE');
  assert.equal(commits.length, 3);
  assert.equal(removals.length, 4);
  assert.ok(Math.min(...removals) > Math.max(...commits), 'an old picture went before every new one was in');
  assert.match(res.reqs[Math.max(...removals)].path, /^\/v1\/appScreenshotSets\//);
});

test('pictures go in the order a person sees in a folder, 2 before 10, and the dry run names them in that order', async (t) => {
  const r = await rig(t);
  const shots = Object.fromEntries(['1', '2', '10'].map((n) => [`APP_IPHONE_67/${n}.png`, png(1290, 2796, `numbered ${n}`)]));
  const pictures = writeFolder(path.join(r.work, 'pictures-numbered'), shots);
  const withPictures = (...extra: string[]) => [...args(r).map((a) => (a === r.pictures ? pictures : a)), ...extra];
  const dry = await go(r, withPictures('--dry-run'));
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /9 pictures: APP_IPHONE_67 in this order: 1\.png, 2\.png, 10\.png/);
  const res = await go(r, withPictures());
  assert.equal(res.code, 0, res.out);
  const v = record(r.store);
  assert.ok(v);
  assert.deepEqual(picturesOf(r.store, v).APP_IPHONE_67, ['1', '2', '10'].map((n) => md5(shots[`APP_IPHONE_67/${n}.png`])));
});

test('a set that would hold more than ten pictures before its old ones go is refused before any picture is written, in a dry run too', async (t) => {
  const r = await rig(t, (s) => {
    const set = s.sets.find((x) => x.localizationId === 'loc-live' && x.displayType === 'APP_IPHONE_67');
    assert.ok(set);
    for (let i = 0; i < 7; i++) addShot(s, set, `old-67-${i}.png`, png(1290, 2796, `old 67 extra ${i}`));
  });
  // Nine stand in the 67 set and the folder brings two new ones: eleven at once.
  const dry = await go(r, args(r, '--dry-run'));
  assert.equal(dry.code, 1, dry.out);
  assert.match(dry.out, /stopped at 9 pictures: APP_IPHONE_67 would hold 11/);
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 9 pictures: APP_IPHONE_67 would hold 11/);
  assert.deepEqual(res.writes.filter((q) => q.path.startsWith('/v1/appScreenshot')).map((q) => `${q.method} ${q.path}`), []);
});

test('unfinished pictures a stopped run left go first and are not counted, so five old and five half-made leave room for five new', async (t) => {
  const leftovers: string[] = [];
  const r = await rig(t, (s) => {
    prepared(s);
    const set = s.sets.find((x) => x.localizationId === 'loc-1016');
    assert.ok(set);
    for (let i = 0; i < 4; i++) addShot(s, set, `prepared-67-${i}.png`, png(1290, 2796, `prepared 67 ${i}`));
    // Reserved by a run whose answer was lost, and never uploaded.
    for (let i = 0; i < 5; i++) {
      const id = `shot-${++s.seq}`;
      leftovers.push(id);
      s.shots[id] = { id, fileName: `0${i}.png`, fileSize: 100, checksum: null, state: 'AWAITING_UPLOAD', width: null, height: null, file: null, parts: {} };
      set.shotIds.push(id);
    }
  });
  const five = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`APP_IPHONE_67/0${i}.png`, png(1290, 2796, `five ${i}`)]));
  const pictures = writeFolder(path.join(r.work, 'pictures-five'), five);
  const withPictures = (...extra: string[]) => [...args(r).map((a) => (a === r.pictures ? pictures : a)), ...extra];
  const dry = await go(r, withPictures('--dry-run'));
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /9 pictures: APP_IPHONE_67: 5 in the folder; would upload 5, would remove 5 unfinished first, would remove 5/);
  const res = await go(r, withPictures());
  assert.equal(res.code, 0, res.out);
  const v = record(r.store);
  assert.ok(v);
  assert.deepEqual(picturesOf(r.store, v), { APP_IPHONE_67: Object.values(five).map(md5) });
  // The half-made ones went before the first upload.
  const gone = res.reqs.flatMap((q, i) => (q.method === 'DELETE' && leftovers.includes(q.path.split('/').pop() ?? '') ? [i] : []));
  assert.equal(gone.length, 5);
  assert.ok(Math.max(...gone) < res.reqs.findIndex((q) => q.method === 'POST' && q.path === '/v1/appScreenshots'), res.out);
});

test('a picture that ended FAILED is never taken for the same file, whatever its checksum: it goes and the file is uploaded', async (t) => {
  const r = await rig(t, (s) => {
    prepared(s);
    const set = s.sets.find((x) => x.localizationId === 'loc-1016');
    assert.ok(set);
    addShot(s, set, '01-home.png', P67_HOME);
    const failed = s.shots[set.shotIds[set.shotIds.length - 1]];
    failed.state = 'FAILED';
    failed.width = null;
    failed.height = null;
  });
  const res = await go(r, args(r));
  assert.equal(res.code, 0, res.out);
  const v = record(r.store);
  assert.ok(v);
  const set = r.store.sets.find((x) => x.localizationId === 'loc-1016' && x.displayType === 'APP_IPHONE_67');
  assert.ok(set);
  assert.deepEqual(set.shotIds.map((id) => `${r.store.shots[id].checksum} ${r.store.shots[id].state}`), [`${md5(P67_HOME)} COMPLETE`, `${md5(P67_CHAT)} COMPLETE`]);
  assert.equal(count(res, 'POST', '/v1/appScreenshots'), 3);
});

test('an upload that ends FAILED stops the run, and the old pictures stay', async (t) => {
  const r = await rig(t);
  r.srv.failFiles.add('02-chat.png');
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 9 pictures: .*02-chat\.png.*FAILED/);
  const v = record(r.store);
  assert.ok(v);
  const now = picturesOf(r.store, v);
  assert.ok(now.APP_IPHONE_67.includes(md5(OLD_67A)) && now.APP_IPHONE_67.includes(md5(OLD_67B)));
  assert.ok(now.APP_IPHONE_61.includes(md5(OLD_61)));
  assert.deepEqual(now.APP_IPHONE_65, [md5(OLD_65)]);
  assert.equal(count(res, 'DELETE', /./), 0);
});

test('a picture the store reads back at another size stops the run before any old picture goes', async (t) => {
  const r = await rig(t);
  r.srv.misreportSize = true;
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 9 pictures: .*01-home\.png/);
  assert.equal(count(res, 'DELETE', /./), 0);
});

test('a new record that did not bring the demo sign-in along stops the run before the notes, saying what is not set', async (t) => {
  const r = await rig(t, (s) => { s.carriesReviewDetails = false; });
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 5 record: .*demo sign-in.*name: not set, password: not set/);
  // Only the record was made: nothing after it was written, the notes least of all.
  assert.deepEqual(res.writes.map((q) => `${q.method} ${q.path}`), ['POST /v1/appStoreVersions']);
});

test('a record whose demo password is empty stops the run before any write; nothing is copied from the live version', async (t) => {
  const r = await rig(t, (s) => {
    prepared(s);
    const d = s.reviewDetails.find((x) => x.id === 'rd-1016');
    assert.ok(d);
    d.demoAccountPassword = '';
  });
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 5 record: .*demo sign-in.*name: set, password: not set/);
  assert.equal(res.writes.length, 0);
});

test('a dry run reads on past a record without its demo sign-in, shows every later step, and ends saying the run would stop', async (t) => {
  const r = await rig(t, (s) => {
    prepared(s);
    const d = s.reviewDetails.find((x) => x.id === 'rd-1016');
    assert.ok(d);
    d.demoAccountPassword = null;
  });
  const res = await go(r, args(r, '--dry-run', '--submit'));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /5 record: would stop: the demo sign-in on 1\.0\.16 is not complete \(name: set, password: not set\)/);
  for (const step of ['6 release', '8 texts', '9 pictures', '10 review details']) assert.ok(res.out.includes(`\n${step}: `), `${step}:\n${res.out}`);
  assert.match(res.out, /stopped at last line: the run would stop at 5 record/);
  assert.doesNotMatch(res.out, /would be ready|would submit/);
  assert.deepEqual(writesOf(res), []);
});

test('a build or review details not there yet read as none when the store answers them with 404', async (t) => {
  const r = await rig(t, (s) => { s.emptyAs = '404'; });
  const res = await go(r, args(r));
  assert.equal(res.code, 0, res.out);
  assertFilled(r.store, 'PREPARE_FOR_SUBMISSION');
  const bare = await rig(t, (s) => {
    s.emptyAs = '404';
    s.carriesReviewDetails = false;
  });
  const stopped = await go(bare, args(bare));
  assert.equal(stopped.code, 1, stopped.out);
  assert.match(stopped.out, /stopped at 5 record: .*demo sign-in.*name: not set, password: not set/);
});

test('the key: no --key, or no file at its path, is refused before the store is asked', async (t) => {
  const r = await rig(t);
  const noFlag = await go(r, args(r).filter((a, i, all) => a !== '--key' && all[i - 1] !== '--key'));
  assert.equal(noFlag.code, 2, noFlag.out);
  const noFile = await go(r, args(r).map((a) => (a === r.keyPath ? path.join(r.work, `gone-AuthKey_${KEY_ID}.p8`) : a)));
  assert.equal(noFile.code, 1, noFile.out);
  assert.match(noFile.out, /stopped at key/);
  assert.equal(noFlag.reqs.length + noFile.reqs.length, 0);
});

test('the key: a file open to group or others is refused before the store is asked', async (t) => {
  const r = await rig(t);
  chmodSync(r.keyPath, 0o640);
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at key/);
  assert.equal(res.reqs.length, 0);
});

// A pipe at path, with a writer of its own that sends text and closes: a script that opens it reads
// that text and ends, where a pipe with no writer would hold the whole run (and the cases) forever.
function fed(t: TestContext, file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('mkfifo', ['-m', '600', file]);
  const writer = spawn('/bin/sh', ['-c', 'printf "%s" "$1" > "$2"', 'sh', text, file], { stdio: 'ignore' });
  // A script that never opens the pipe leaves the writer waiting: it is ended with the case.
  t.after(() => { if (writer.exitCode === null && writer.signalCode === null) writer.kill(); });
}

test('the key file and the release .env that are no plain file, or past 8 KB, are refused before they are read', async (t) => {
  const r = await rig(t);
  const pipeKey = path.join(r.work, `pipe-AuthKey_${KEY_ID}.p8`);
  fed(t, pipeKey, 'not a key');
  const bigKey = path.join(r.work, `big-AuthKey_${KEY_ID}.p8`);
  sized(bigKey, Buffer.from('not a key'), 8 * 2 ** 10 + 1);
  chmodSync(bigKey, 0o600);
  const pipeHome = path.join(r.work, 'home-pipe');
  fed(t, path.join(pipeHome, '.appstoreconnect', 'harness-release.env'), '# fed\n');
  const bigHome = path.join(r.work, 'home-big');
  writeFolder(path.join(bigHome, '.appstoreconnect'), {
    'harness-release.env': `ASC_KEY_ID=${KEY_ID}\nASC_ISSUER_ID=${ISSUER_ID}\n`.padEnd(8 * 2 ** 10 + 1, '#'),
  });
  const env = /~\/\.appstoreconnect\/harness-release\.env/.source;
  const cases: [string, string, RegExp][] = [
    [pipeKey, r.home, /stopped at key: the key file is not a plain file; not read/],
    [bigKey, r.home, /stopped at key: the key file is 8193 bytes, more than 8 KB; not read/],
    [r.keyPath, pipeHome, new RegExp(`stopped at key: ${env} is not a plain file; not read`)],
    [r.keyPath, bigHome, new RegExp(`stopped at key: ${env} is 8193 bytes, more than 8 KB; not read`)],
  ];
  for (const [key, home, why] of cases) {
    const res = await go({ ...r, home }, [...args(r).map((a) => (a === r.keyPath ? key : a)), '--dry-run']);
    assert.equal(res.code, 1, `${path.basename(key)} ${path.basename(home)}:\n${res.out}`);
    assert.match(res.out, why);
    assert.equal(res.reqs.length, 0);
  }
});

test('the token is made anew when it runs out during a run', async (t) => {
  const r = await rig(t);
  let seen = 0;
  // 25 minutes pass after the tenth answer: longer than any token Apple takes.
  r.srv.afterRequest = (e) => { if (e.api && ++seen === 10) r.clock.t += 25 * 60_000; };
  const res = await go(r, args(r));
  assert.equal(res.code, 0, res.out);
  assert.ok(r.srv.tokens.size >= 2, `${r.srv.tokens.size} tokens`);
});

test('a write whose answer is lost is looked for first, never sent twice', async (t) => {
  const r = await rig(t);
  r.srv.dropAnswer = (e) => e.method === 'POST' && e.path === '/v1/appStoreVersions';
  const res = await go(r, args(r));
  assert.equal(res.code, 0, res.out);
  assert.equal(count(res, 'POST', '/v1/appStoreVersions'), 1);
  assert.equal(r.store.versions.filter((v) => v.versionString === '1.0.16').length, 1);
});

test('each read-back waits while the store lags behind its writes', async (t) => {
  const r = await rig(t);
  r.srv.lagLooks = 3;
  const res = await go(r, args(r, '--submit'));
  assert.equal(res.code, 0, res.out);
  const v = record(r.store);
  assert.ok(v);
  assert.equal(v.state, 'WAITING_FOR_REVIEW');
  assert.deepEqual(textsOf(r.store, v), NEW);
});

test('a read-back that never shows gives up within its limit, naming what it waited for', async (t) => {
  const r = await rig(t, prepared);
  r.srv.lagLooks = 1_000_000;
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 6 release: .*waited .* for the release choice MANUAL/);
  assert.ok(res.reqs.length < 150, `${res.reqs.length} requests`);
});

test('everything is read again before the last line: a set the store shows late on a new record stops the run before any submission, and the next run removes it', async (t) => {
  // The 65 set is not on the version on sale; the store shows a copy of it on the new record only after
  // the run has read the record's sets.
  const r = await rig(t, (s) => {
    const set65 = s.sets.find((x) => x.displayType === 'APP_IPHONE_65');
    assert.ok(set65);
    for (const id of set65.shotIds) delete s.shots[id];
    s.sets.splice(s.sets.indexOf(set65), 1);
  });
  let late = true;
  r.srv.afterRequest = (e) => {
    const lid = /^\/v1\/appStoreVersionLocalizations\/([^/]+)\/appScreenshotSets$/.exec(e.path)?.[1];
    if (!late || e.method !== 'GET' || !lid || lid === 'loc-live') return;
    late = false;
    addShot(r.store, addSet(r.store, lid, 'APP_IPHONE_65'), 'old-65.png', OLD_65);
  };
  const first = await go(r, args(r, '--submit'));
  assert.equal(first.code, 1, first.out);
  assert.match(first.out, /stopped at last line: read again, the record differs from what was written: it has an APP_IPHONE_65 set the folder doesn't; run again/);
  assert.equal(first.writes.filter((q) => q.path.startsWith('/v1/reviewSubmission')).length, 0);
  r.clock.t += 60_000;
  const again = await go(r, args(r, '--submit'));
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /last line: read again, as written/);
  assertFilled(r.store, 'WAITING_FOR_REVIEW');
});

test('without --submit the run ends on its last line and submits nothing', async (t) => {
  const r = await rig(t);
  const res = await go(r, args(r));
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /1\.0\.16, build 106, release MANUAL, countries 102 of 120 on, pictures 3\b/);
  assert.equal(res.writes.filter((q) => q.path.startsWith('/v1/reviewSubmission')).length, 0);
  assert.equal(record(r.store)?.state, 'PREPARE_FOR_SUBMISSION');
});

test('--submit makes a submission, puts the version in it and submits it; the version reads WAITING_FOR_REVIEW', async (t) => {
  const r = await rig(t);
  const res = await go(r, args(r, '--submit'));
  assert.equal(res.code, 0, res.out);
  assert.equal(record(r.store)?.state, 'WAITING_FOR_REVIEW');
  assert.equal(count(res, 'POST', '/v1/reviewSubmissions'), 1);
  assert.equal(count(res, 'POST', '/v1/reviewSubmissionItems'), 1);
  const submits = res.reqs.filter((q) => q.method === 'PATCH' && q.path.startsWith('/v1/reviewSubmissions/'));
  assert.deepEqual(submits.map((q) => q.body.data.attributes), [{ submitted: true }]);
  assert.match(res.out, /WAITING_FOR_REVIEW/);
});

test('a submission the store has already moved on, in review or waiting for the export answer, counts as submitted, naming the state', async (t) => {
  for (const state of ['IN_REVIEW', 'WAITING_FOR_EXPORT_COMPLIANCE']) {
    const r = await rig(t);
    r.srv.afterRequest = (e) => {
      const v = record(r.store);
      if (e.method === 'PATCH' && e.path.startsWith('/v1/reviewSubmissions/') && v) v.state = state;
    };
    const res = await go(r, args(r, '--submit'));
    assert.equal(res.code, 0, `${state}:\n${res.out}`);
    assert.match(res.out, new RegExp(`11 submission: 1\\.0\\.16 is ${state}`));
  }
});

test('a run that stops after the submission was sent says it may have been submitted', async (t) => {
  const r = await rig(t);
  let sent = false;
  r.srv.failOn = (e) => {
    if (e.method === 'PATCH' && e.path.startsWith('/v1/reviewSubmissions/')) sent = true;
    return sent && e.method === 'GET' && /^\/v1\/appStoreVersions\/[^/]+$/.test(e.path) ? { status: 503, body: apiError('503', 'BUSY', 'Try again later.') } : null;
  };
  const res = await go(r, args(r, '--submit'));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 11 submission: .*status 503.*; it may have been submitted: look at the version on the website before running again/);
  assert.equal(record(r.store)?.state, 'WAITING_FOR_REVIEW');
});

test('a submission answered with what cannot be read, which the store then never shows, may have been submitted', async (t) => {
  for (const [how, reply] of UNREADABLE) {
    const r = await rig(t);
    // The store never applies it: only the look after it can say whether it went.
    r.srv.failOn = (e) => (e.method === 'PATCH' && e.path.startsWith('/v1/reviewSubmissions/') ? reply : null);
    const res = await go(r, args(r, '--submit'));
    assert.equal(res.code, 1, `${how}:\n${res.out}`);
    assert.match(res.out, /stopped at 11 submission: waited .*; it may have been submitted: look at the version on the website before running again/);
    assert.equal(count(res, 'PATCH', /^\/v1\/reviewSubmissions\//), 1);
  }
});

test('a submission Apple refuses leaves the record in its draft; the next run submits that draft and makes nothing again', async (t) => {
  const r = await rig(t);
  r.srv.failOn = (e) => (e.method === 'PATCH' && e.path.startsWith('/v1/reviewSubmissions/')
    ? { status: 409, body: apiError('409', 'STATE_ERROR', 'The submission is not ready.') }
    : null);
  const first = await go(r, args(r, '--submit'));
  assert.equal(first.code, 1, first.out);
  assert.match(first.out, /stopped at 11 submission: .*409/);
  assert.doesNotMatch(first.out, /may have been submitted/);
  assert.equal(record(r.store)?.state, 'READY_FOR_REVIEW');
  r.srv.failOn = null;
  r.clock.t += 60_000;
  const again = await go(r, args(r, '--submit'));
  assert.equal(again.code, 0, again.out);
  assert.deepEqual(writesOf(again), [`PATCH /v1/reviewSubmissions/${r.store.submissions[0].id}`]);
  assert.equal(r.store.submissions.length, 1);
  assertFilled(r.store, 'WAITING_FOR_REVIEW');
});

test('an item put in the submission after step 3 stops the run just before it is submitted, sending nothing: a new submission or an earlier run\'s draft', async (t) => {
  const why = /stopped at 11 submission: the review submission now holds something besides 1\.0\.16; nothing was submitted/;
  const other = (s: Store, submissionId: string) => s.items.push({ id: 'item-other', submissionId, versionId: 'ver-live' });
  const fresh = await rig(t);
  fresh.srv.afterRequest = (e) => {
    if (e.method === 'POST' && e.path === '/v1/reviewSubmissionItems') other(fresh.store, fresh.store.submissions[0].id);
  };
  const made = await go(fresh, args(fresh, '--submit'));
  assert.equal(made.code, 1, made.out);
  assert.match(made.out, why);
  assert.equal(count(made, 'PATCH', /^\/v1\/reviewSubmissions\//), 0);
  // An earlier run left the record in its draft, which held only it at step 3.
  const r = await rig(t);
  r.srv.failOn = (e) => (e.method === 'PATCH' && e.path.startsWith('/v1/reviewSubmissions/') ? { status: 409, body: apiError('409', 'STATE_ERROR', 'Not ready.') } : null);
  assert.equal((await go(r, args(r, '--submit'))).code, 1);
  r.srv.failOn = null;
  let looked = false;
  r.srv.afterRequest = (e) => {
    if (!looked && e.method === 'GET' && /^\/v1\/reviewSubmissions\/[^/]+\/items$/.test(e.path)) {
      looked = true;
      other(r.store, r.store.submissions[0].id);
    }
  };
  const res = await go(r, args(r, '--submit'));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, why);
  assert.deepEqual(res.writes, []);
  assert.equal(record(r.store)?.state, 'READY_FOR_REVIEW');
});

test('a version of another number in a draft submission stops the run, and the draft is left as it is', async (t) => {
  const r = await rig(t, (s) => {
    const v = prepared(s);
    v.versionString = '1.0.17';
    v.state = 'READY_FOR_REVIEW';
    s.submissions.push({ id: 'sub-other', state: 'READY_FOR_REVIEW' });
    s.items.push({ id: 'item-other', submissionId: 'sub-other', versionId: v.id });
  });
  const res = await go(r, args(r, '--submit'));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 3 in flight: .*1\.0\.17/);
  assert.equal(res.writes.length, 0);
});

test('the version reading READY_FOR_REVIEW beside an empty draft submission stops the run: that draft is not where it waits', async (t) => {
  const r = await rig(t, (s) => {
    prepared(s).state = 'READY_FOR_REVIEW';
    s.submissions.push({ id: 'sub-empty', state: 'READY_FOR_REVIEW' });
  });
  const res = await go(r, args(r, '--submit'));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 3 in flight: 1\.0\.16 is READY_FOR_REVIEW/);
  assert.equal(res.writes.length, 0);
});

test('a text the store keeps otherwise than sent stops the run, showing what it holds beside what was sent', async (t) => {
  const r = await rig(t, prepared);
  r.srv.alterText = (text) => text.replace(/\.$/, '');
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 8 texts: waited .* for the texts description, [^\n]*\n {2}description\n {4}holds: "Check on your agents from anywhere"\n {4}sent: {2}"Check on your agents from anywhere\."/);
});

test("Apple's errors are printed as status, code and title only", async (t) => {
  const r = await rig(t);
  r.srv.failOn = (e) => (e.method === 'PATCH' && e.path.startsWith('/v1/appStoreVersionLocalizations/')
    ? {
      status: 409,
      body: { errors: [{ id: 'e-1', status: '409', code: 'ENTITY_ERROR.ATTRIBUTE.INVALID', title: 'An attribute value is invalid.', detail: 'Rejected sk-live-7Hq2SECRETx9 for this account.', source: { pointer: '/data/attributes/description' } }] },
    }
    : null);
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 8 texts/);
  for (const part of ['409', 'ENTITY_ERROR.ATTRIBUTE.INVALID', 'An attribute value is invalid.']) assert.ok(res.out.includes(part), `${part}:\n${res.out}`);
  assert.ok(!res.out.includes('SECRET') && !res.out.includes('Rejected'), res.out);
});

// -- what the run refuses to take as given --------------------------------------------------------

test('a command line without --version, --build or --countries, or with a version or build of another shape, gets the usage and asks nothing', async (t) => {
  const r = await rig(t);
  const without = (flag: string) => args(r).filter((a, i, all) => a !== flag && all[i - 1] !== flag);
  const swapped = (from: string, to: string) => args(r).map((a) => (a === from ? to : a));
  for (const argv of [without('--version'), without('--build'), without('--countries'), swapped('1.0.16', '1.0.16&filter[app]=x'), swapped('106', 'latest')]) {
    const res = await go(r, argv);
    assert.equal(res.code, 2, res.out);
    assert.match(res.out, /--version 1\.0\.16 --build 106/);
    assert.equal(res.reqs.length, 0);
  }
});

test('an extra or unknown argument gets the usage and its place, never its value, and asks nothing', async (t) => {
  // A key path given twice, as a pattern that matches two files does: it carries a key's id.
  const r = await rig(t);
  const other = path.join(r.work, 'AuthKey_OTHERKEY99.p8');
  for (const [extra, why] of [
    [[other], /argument 13 is not an option this script takes/],
    [['--', other], /argument 13 is not an option this script takes/],
    [[`--kee=${other}`], /argument 13 is not an option this script takes/],
    [[`--submit=${other}`], /argument 13 takes no value/],
  ] as const) {
    const res = await go(r, args(r, ...extra));
    assert.equal(res.code, 2, res.out);
    assert.match(res.out, why);
    assert.match(res.out, /--version 1\.0\.16 --build 106/);
    assert.ok(!res.out.includes('OTHERKEY99'), res.out);
    assert.equal(res.reqs.length, 0);
  }
});

test('a countries file with a row that is not "<territory> <true|false>", a territory twice, no territory, or none at all is refused before the store is asked', async (t) => {
  const r = await rig(t);
  for (const [text, why] of [
    ['# territories\nXAA true\nZembla yes\n', /line 3 .*is not "<territory> <true\|false>"/],
    ['XAA true\nXAA false\n', /XAA is twice/],
    ['# nothing here\n\n', /names no territory/],
  ] as const) {
    writeFileSync(r.countries, text);
    const res = await go(r, args(r));
    assert.equal(res.code, 1, res.out);
    assert.match(res.out, /stopped at 1 countries/);
    assert.match(res.out, why);
    assert.equal(res.reqs.length, 0);
  }
  const gone = await go(r, args(r).map((a) => (a === r.countries ? path.join(r.work, 'no-countries.txt') : a)));
  assert.equal(gone.code, 1, gone.out);
  assert.match(gone.out, /stopped at 1 countries: can't read/);
  assert.equal(gone.reqs.length, 0);
});

test('a pictures folder of no display type, a file that is no PNG or has transparency, an empty set, more than ten pictures or a folder that is not there is refused before the store is asked', async (t) => {
  const r = await rig(t);
  const trns = png(1290, 2796, 'with tRNS', 3);
  const eleven = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`APP_IPHONE_67/${String(i).padStart(2, '0')}.png`, png(1290, 2796, `eleven ${i}`)]));
  const folders: [Record<string, Buffer>, RegExp][] = [
    [{ 'APP_IPHONE_58/01.png': png(1125, 2436, 'old phone') }, /APP_IPHONE_58 is not a display type/],
    [{ 'APP_IPHONE_67/01.jpg': P67_HOME }, /APP_IPHONE_67\/01\.jpg is not a PNG/],
    [{ 'APP_IPHONE_67/01.png': Buffer.from('words, not a picture') }, /APP_IPHONE_67\/01\.png is not a PNG/],
    // "Images can't include alpha channels or transparencies" (App Store Connect Help, screenshot
    // specifications).
    [{ 'APP_IPHONE_67/01.png': png(1290, 2796, 'with alpha', 6) }, /APP_IPHONE_67\/01\.png has transparency/],
    // A palette (colour type 3) with a tRNS chunk: transparency with no alpha channel.
    [{ 'APP_IPHONE_67/01.png': Buffer.concat([trns.subarray(0, 33), Buffer.from('0000000174524e530000000000', 'hex'), trns.subarray(33)]) }, /APP_IPHONE_67\/01\.png has transparency/],
    [{ 'APP_IPHONE_67/.keep': Buffer.from('') }, /APP_IPHONE_67 holds no picture/],
    [{ '.keep': Buffer.from('') }, /holds no display type folder/],
    [eleven, /APP_IPHONE_67 holds 11 pictures/],
  ];
  for (const [i, [files, why]] of folders.entries()) {
    const pictures = writeFolder(path.join(r.work, `pictures-${i}`), files);
    const res = await go(r, args(r).map((a) => (a === r.pictures ? pictures : a)));
    assert.equal(res.code, 1, res.out);
    assert.match(res.out, /stopped at 9 pictures/);
    assert.match(res.out, why);
    assert.equal(res.reqs.length, 0);
  }
  for (const flag of ['--texts', '--pictures']) {
    const res = await go(r, args(r).map((a, i, all) => (all[i - 1] === flag ? path.join(r.work, 'not-there') : a)));
    assert.equal(res.code, 1, res.out);
    assert.match(res.out, /can't read/);
    assert.equal(res.reqs.length, 0);
  }
});

test("a text file that is empty, longer than Apple takes or not UTF-8 is refused before the store is asked, in a dry run too", async (t) => {
  const r = await rig(t);
  const cases: [string, string | Buffer, RegExp][] = [
    // An empty file never wipes a text: leaving the file out keeps it.
    ['description.txt', '\n  \n', /description\.txt is empty/],
    ['notes.txt', '', /notes\.txt is empty/],
    // Apple's limits (App Store Connect Help): keywords and the notes in bytes, the rest in characters.
    ['description.txt', 'd'.repeat(4001), /description\.txt is 4001 characters; Apple takes at most 4000/],
    ['whats-new.txt', 'w'.repeat(4001), /whats-new\.txt is 4001 characters; Apple takes at most 4000/],
    ['promotional.txt', 'p'.repeat(171), /promotional\.txt is 171 characters; Apple takes at most 170/],
    ['keywords.txt', 'é'.repeat(51), /keywords\.txt is 102 bytes; Apple takes at most 100/],
    ['notes.txt', `${'n'.repeat(3999)}é`, /notes\.txt is 4001 bytes; Apple takes at most 4000/],
    ['description.txt', Buffer.from([0x41, 0xff, 0x42]), /description\.txt is not UTF-8/],
  ];
  for (const [i, [file, content, why]] of cases.entries()) {
    const texts = writeFolder(path.join(r.work, `texts-${i}`), { [file]: content });
    for (const extra of [[], ['--dry-run']]) {
      const res = await go(r, [...args(r).map((a) => (a === r.texts ? texts : a)), ...extra]);
      assert.equal(res.code, 1, `${file} ${extra}:\n${res.out}`);
      assert.match(res.out, /stopped at 8 texts: /);
      assert.match(res.out, why);
      assert.equal(res.reqs.length, 0);
    }
  }
  // Apple's limits themselves go through.
  const full = writeFolder(path.join(r.work, 'texts-full'), {
    'description.txt': 'd'.repeat(4000), 'keywords.txt': 'é'.repeat(50), 'promotional.txt': 'p'.repeat(170), 'whats-new.txt': 'w'.repeat(4000),
  });
  const res = await go(r, [...args(r).map((a) => (a === r.texts ? full : a)), '--dry-run']);
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /keywords, 100 of 100 bytes/);
});

// A file is made to its size without its bytes written: what is past the head reads as zeros.
function sized(file: string, head: Buffer, size: number): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, head);
  truncateSync(file, size);
}

test('a picture or a text file larger than its bound is refused by its size before it is read, naming it, in a dry run too', async (t) => {
  const r = await rig(t);
  const pictures = path.join(r.work, 'pictures-big');
  // A PNG of the right size and no transparency, bytes past its head and all: only its length is wrong.
  sized(path.join(pictures, 'APP_IPHONE_67', '01-home.png'), P67_HOME, 30 * 2 ** 20 + 1);
  for (const extra of [['--dry-run'], []]) {
    const res = await go(r, [...args(r).map((a) => (a === r.pictures ? pictures : a)), ...extra]);
    assert.equal(res.code, 1, res.out);
    assert.match(res.out, /stopped at 9 pictures: APP_IPHONE_67\/01-home\.png is over 30 MB; not read/);
    assert.equal(res.reqs.length, 0);
  }
  // Eight bytes for each unit of a text's limit: past that no file holds a text Apple takes.
  const cases: [string, number, RegExp][] = [
    ['keywords.txt', 801, /keywords\.txt is 801 bytes on disk, more than a text of at most 100 bytes can be; not read/],
    ['notes.txt', 32_001, /notes\.txt is 32001 bytes on disk, more than a text of at most 4000 bytes can be; not read/],
    ['description.txt', 32_001, /description\.txt is 32001 bytes on disk, more than a text of at most 4000 characters can be; not read/],
  ];
  for (const [i, [file, size, why]] of cases.entries()) {
    const texts = path.join(r.work, `texts-big-${i}`);
    sized(path.join(texts, file), Buffer.from('words'), size);
    for (const extra of [['--dry-run'], []]) {
      const res = await go(r, [...args(r).map((a) => (a === r.texts ? texts : a)), ...extra]);
      assert.equal(res.code, 1, `${file} ${extra}:\n${res.out}`);
      assert.match(res.out, /stopped at 8 texts: /);
      assert.match(res.out, why);
      assert.equal(res.reqs.length, 0);
    }
  }
  // A file at the bound goes on to be read: its CRLF line ends and blank space at its end are dropped.
  const blank = writeFolder(path.join(r.work, 'texts-blank'), { 'keywords.txt': `terminal,agent${'\r\n'.repeat(393)}`, 'whats-new.txt': NEW.whatsNew });
  assert.equal(statSync(path.join(blank, 'keywords.txt')).size, 800);
  const res = await go(r, [...args(r).map((a) => (a === r.texts ? blank : a)), '--dry-run']);
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /keywords, 14 of 100 bytes/);
});

test('a countries, text or picture file that is no plain file, or a countries file past its bound, is refused before it is read, naming it, in a dry run too', async (t) => {
  const r = await rig(t);
  // A device says it holds 0 bytes, and one like /dev/zero never ends: /dev/null stands in for it.
  const linked = (file: string) => {
    mkdirSync(path.dirname(file), { recursive: true });
    symlinkSync('/dev/null', file);
    return file;
  };
  const countries = linked(path.join(r.work, 'countries-device.txt'));
  const texts = path.join(r.work, 'texts-device');
  linked(path.join(texts, 'keywords.txt'));
  const pictures = path.join(r.work, 'pictures-device');
  linked(path.join(pictures, 'APP_IPHONE_67', '01-home.png'));
  // About 200 rows fit with room; this is far past them.
  const long = path.join(r.work, 'countries-long.txt');
  writeFileSync(long, `${'# a comment line\n'.repeat(1000)}XAA true\n`);
  const cases: [string, string, RegExp][] = [
    [r.countries, countries, /stopped at 1 countries: the countries file is not a plain file; not read/],
    [r.countries, '/dev/null', /stopped at 1 countries: the countries file is not a plain file; not read/],
    [r.countries, long, /stopped at 1 countries: the countries file is 17009 bytes; one of about 200 territories is at most 16 KB; not read/],
    [r.texts, texts, /stopped at 8 texts: keywords\.txt is not a plain file; not read/],
    [r.pictures, pictures, /stopped at 9 pictures: APP_IPHONE_67\/01-home\.png is not a plain file; not read/],
  ];
  for (const [given, instead, why] of cases) {
    for (const extra of [['--dry-run'], []]) {
      const res = await go(r, [...args(r).map((a) => (a === given ? instead : a)), ...extra]);
      assert.equal(res.code, 1, `${instead} ${extra}:\n${res.out}`);
      assert.match(res.out, why);
      assert.equal(res.reqs.length, 0);
    }
  }
  // A link to a plain file is read as the file.
  const link = path.join(r.work, 'countries-link.txt');
  symlinkSync(r.countries, link);
  const res = await go(r, [...args(r).map((a) => (a === r.countries ? link : a)), '--dry-run']);
  assert.equal(res.code, 0, res.out);
});

test('a file in the texts folder whose name the script does not know is refused before the store is asked, naming the names it knows', async (t) => {
  const r = await rig(t);
  const texts = writeFolder(path.join(r.work, 'texts-misspelt'), { 'description.txt': 'A description.', 'whatsnew.txt': 'Spelt another way.' });
  const res = await go(r, args(r).map((a) => (a === r.texts ? texts : a)));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 8 texts: whatsnew\.txt is not a text this script knows: description\.txt, keywords\.txt, promotional\.txt, whats-new\.txt, notes\.txt/);
  assert.equal(res.reqs.length, 0);
});

test("What's New left empty on a version after the first stops the run at its last line, before any submission; a dry run says so too", async (t) => {
  // A new record starts with no What's New, and Apple asks it of every version after the first.
  const r = await rig(t);
  const texts = writeFolder(path.join(r.work, 'texts-no-news'), { 'description.txt': `${NEW.description}\n` });
  const withTexts = (...extra: string[]) => [...args(r).map((a) => (a === r.texts ? texts : a)), ...extra];
  const dry = await go(r, withTexts('--dry-run', '--submit'));
  assert.equal(dry.code, 1, dry.out);
  assert.match(dry.out, /What's New is empty/);
  assert.equal(dry.writes.length, 0);
  const res = await go(r, withTexts('--submit'));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at last line: What's New is empty/);
  assert.equal(res.writes.filter((q) => q.path.startsWith('/v1/reviewSubmission')).length, 0);
  assert.equal(record(r.store)?.state, 'PREPARE_FOR_SUBMISSION');
});

test('a dry run with no record never says a text is as given: a new record may not start with it', async (t) => {
  const r = await rig(t);
  const texts = writeFolder(path.join(r.work, 'texts-as-live'), { 'description.txt': OLD.description, 'whats-new.txt': OLD.whatsNew });
  const res = await go(r, [...args(r).map((a) => (a === r.texts ? texts : a)), '--dry-run']);
  assert.equal(res.code, 0, res.out);
  assert.doesNotMatch(res.out, /as given/);
  assert.match(res.out, /8 texts: description, [^\n]*\n {4}on sale: +"Your agents keep working\."\n {4}would be: "Your agents keep working\."/);
});

test("a text file's byte order mark is dropped and its CRLF line ends go as LF", async (t) => {
  const r = await rig(t, prepared);
  const texts = writeFolder(path.join(r.work, 'texts-crlf'), { 'description.txt': '\uFEFFFirst line.\r\nSecond line.\r\n' });
  const res = await go(r, args(r).map((a) => (a === r.texts ? texts : a)));
  assert.equal(res.code, 0, res.out);
  const v = record(r.store);
  assert.ok(v);
  assert.equal(textsOf(r.store, v).description, 'First line.\nSecond line.');
});

test("the key's ids come from the environment before the release .env; with neither, or a key file that is no key, the run is refused before the store is asked", async (t) => {
  const r = await rig(t);
  const envFile = path.join(r.home, '.appstoreconnect', 'harness-release.env');
  writeFileSync(envFile, 'ASC_KEY_ID=WRONGKEY99\nASC_ISSUER_ID=wrong-issuer\n');
  const fromEnv = await go(r, args(r, '--dry-run'), { ASC_KEY_ID: KEY_ID, ASC_ISSUER_ID: ISSUER_ID });
  assert.equal(fromEnv.code, 0, fromEnv.out);
  writeFileSync(envFile, '# no ids here\n');
  const neither = await go(r, args(r));
  assert.equal(neither.code, 1, neither.out);
  assert.match(neither.out, /stopped at key: ASC_KEY_ID and ASC_ISSUER_ID/);
  assert.equal(neither.reqs.length, 0);
  writeFileSync(r.keyPath, 'not a key');
  const noKey = await go(r, args(r), { ASC_KEY_ID: KEY_ID, ASC_ISSUER_ID: ISSUER_ID });
  assert.equal(noKey.code, 1, noKey.out);
  assert.match(noKey.out, /stopped at key: the key file is not a private key/);
  assert.equal(noKey.reqs.length, 0);
});

test('a version of that name already on sale is refused, not filled again', async (t) => {
  const r = await rig(t);
  const res = await go(r, args(r).map((a) => (a === '1.0.16' ? '1.0.15' : a === '106' ? '97' : a)));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 3 in flight: 1\.0\.15 is READY_FOR_DISTRIBUTION/);
  assert.equal(res.writes.length, 0);
});

test('two builds of the same number and version are refused, not one of them picked', async (t) => {
  const r = await rig(t, (s) => { s.builds.push({ id: 'build-106b', version: '106', processingState: 'VALID', preReleaseVersionId: 'prv-1016' }); });
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 2 build: 2 builds 106 of 1\.0\.16/);
  assert.equal(res.writes.length, 0);
});

test('a filter is not taken to match exactly: an app whose bundle id only starts the same, or build 1060 for 106, is never the one used', async (t) => {
  const r = await rig(t, (s) => { s.otherApps.push({ id: 'app-beta', bundleId: 'ai.autonomous.harness.ios.beta' }); });
  const res = await go(r, args(r));
  assert.equal(res.code, 0, res.out);
  assertFilled(r.store, 'PREPARE_FOR_SUBMISSION');
  const longer = await rig(t, (s) => { s.builds[1].version = '1060'; });
  const build = await go(longer, args(longer));
  assert.equal(build.code, 1, build.out);
  assert.match(build.out, /stopped at 2 build: no build 106 of 1\.0\.16/);
  assert.equal(build.writes.length, 0);
});

test('a record with no en-US texts stops the run at its texts, or at its pictures when no texts are given', async (t) => {
  const r = await rig(t, (s) => {
    prepared(s);
    const l = s.localizations.find((x) => x.id === 'loc-1016');
    assert.ok(l);
    l.locale = 'en-GB';
  });
  const texts = await go(r, args(r));
  assert.equal(texts.code, 1, texts.out);
  assert.match(texts.out, /stopped at 8 texts: the record has no en-US texts/);
  r.clock.t += 60_000;
  const pictures = await go(r, ['--version', '1.0.16', '--build', '106', '--countries', r.countries, '--key', r.keyPath, '--pictures', r.pictures]);
  assert.equal(pictures.code, 1, pictures.out);
  assert.match(pictures.out, /stopped at 9 pictures: the record has no en-US texts/);
  assert.equal(pictures.writes.length, 0);
});

test('a record with texts in a language besides en-US stops the run before its texts are written, naming the languages; a dry run says so and reads on', async (t) => {
  // zz: a made-up language, one the script does not fill.
  const r = await rig(t, (s) => {
    prepared(s);
    s.localizations.push({ id: 'loc-1016-zz', versionId: 'ver-1016', locale: 'zz', ...OLD });
  });
  const dry = await go(r, args(r, '--dry-run'));
  assert.equal(dry.code, 1, dry.out);
  assert.match(dry.out, /8 texts: languages: en-US, zz\n8 texts: would stop: the record also has texts in zz, which this script doesn't fill/);
  assert.match(dry.out, /\n9 pictures: /);
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 8 texts: the record also has texts in zz, which this script doesn't fill: remove them on the website, then run again/);
  assert.equal(res.writes.filter((q) => q.path.startsWith('/v1/appStoreVersionLocalizations/')).length, 0);
});

test('a dry run with no record yet reads the live version and makes nothing', async (t) => {
  const r = await rig(t);
  const res = await go(r, args(r, '--dry-run', '--submit'));
  assert.equal(res.code, 0, res.out);
  assert.deepEqual(res.reqs.filter((q) => q.method !== 'GET').map((q) => `${q.method} ${q.path}`), []);
  assert.match(res.out, /5 record: would make 1\.0\.16/);
  assert.ok(res.out.includes(OLD.description) && res.out.includes(NEW.description), res.out);
  assert.equal(record(r.store), undefined);
});

// -- what the run does with the store's answers ---------------------------------------------------

test('an answer that is not JSON, or of a shape the script does not know, stops the run without quoting it', async (t) => {
  const secret = 'sk-live-7Hq2SECRETx9';
  const r = await rig(t);
  r.srv.failOn = (e) => (e.path.endsWith('/appAvailabilityV2') ? { status: 200, body: Buffer.from(`<html>${secret}</html>`), type: 'text/html' } : null);
  const page = await go(r, args(r));
  assert.equal(page.code, 1, page.out);
  assert.match(page.out, /stopped at 1 countries: GET \/v1\/apps\/app-1\/appAvailabilityV2: the answer is not JSON/);
  r.srv.failOn = (e) => (e.path.endsWith('/territoryAvailabilities') ? { status: 200, body: { data: [{ id: secret }] } } : null);
  const shape = await go(r, args(r));
  assert.equal(shape.code, 1, shape.out);
  assert.match(shape.out, /stopped at 1 countries: unexpected TypeError/);
  assert.ok(!page.out.includes(secret) && !shape.out.includes(secret));
});

test('a next link to another address is not followed: the token goes to the store only', async (t) => {
  const r = await rig(t);
  r.srv.nextBase = r.srv.url.replace('127.0.0.1', 'localhost');
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 1 countries: .*another address/);
  assert.deepEqual(res.reqs.filter((q) => !q.host.startsWith('127.0.0.1:')).map((q) => q.host), []);
});

test('a redirect is not followed: what a write carries, the notes here, goes to the store only', async (t) => {
  const r = await rig(t);
  const elsewhere = r.srv.url.replace('127.0.0.1', 'localhost');
  r.srv.failOn = (e) => (e.method === 'PATCH' && e.path.startsWith('/v1/appStoreReviewDetails/') && e.host.startsWith('127.0.0.1:')
    ? { status: 307, location: `${elsewhere}${e.path}` }
    : null);
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 10 review details: PATCH \/v1\/appStoreReviewDetails\/[^:]+: status 307/);
  assert.deepEqual(res.reqs.filter((q) => !q.host.startsWith('127.0.0.1:')).map((q) => `${q.method} ${q.host}`), []);
});

test("a redirect from the file server is not followed: a picture's bytes and the headers the store asked for go to its address only", async (t) => {
  const cases: [string, number, RegExp][] = [
    ['GET', 302, /stopped at 4 save: fetching APP_IPHONE_67\/01-old-67-a\.png: status 302/],
    ['PUT', 307, /stopped at 9 pictures: uploading APP_IPHONE_61\/01-home\.png: status 307/],
  ];
  for (const [method, status, why] of cases) {
    const r = await rig(t);
    const elsewhere = r.srv.url.replace('127.0.0.1', 'localhost');
    r.srv.failOn = (e) => (!e.api && e.method === method && e.host.startsWith('127.0.0.1:') ? { status, location: `${elsewhere}${e.path}` } : null);
    const res = await go(r, args(r));
    assert.equal(res.code, 1, `${method}:\n${res.out}`);
    assert.match(res.out, why);
    assert.deepEqual(res.reqs.filter((q) => !q.host.startsWith('127.0.0.1:')).map((q) => `${q.method} ${q.host}`), []);
    assert.equal(count(res, 'DELETE', /./), 0);
  }
});

test('a read that fails once, with no answer, 429 or a server error, is tried again, inside a wait too', async (t) => {
  const busy = (status: number): Reply => ({ status, body: apiError(String(status), 'BUSY', 'Try again later.') });
  const inWait = (e: Entry) => e.method === 'GET' && /^\/v1\/appScreenshots\/[^/]+$/.test(e.path);
  for (const status of [0, 429, 503]) {
    const r = await rig(t);
    if (status) {
      const left = new Set(['availability', 'wait']);
      r.srv.failOn = (e) => {
        const which = e.path.endsWith('/appAvailabilityV2') ? 'availability' : inWait(e) ? 'wait' : null;
        return which && left.delete(which) ? busy(status) : null;
      };
    } else {
      r.srv.dropAnswer = inWait;
    }
    const res = await go(r, args(r));
    assert.equal(res.code, 0, `${status}:\n${res.out}`);
    assertFilled(r.store, 'PREPARE_FOR_SUBMISSION');
  }
});

test('a read that keeps failing stops the run after a bounded number of tries, naming it', async (t) => {
  const r = await rig(t);
  r.srv.dropAnswer = (e) => e.method === 'GET' && e.path.endsWith('/appAvailabilityV2');
  r.srv.keepDropping = true;
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 1 countries: no answer to GET \/v1\/apps\/app-1\/appAvailabilityV2 in 3 tries/);
  assert.equal(count(res, 'GET', /\/appAvailabilityV2$/), 3);
  r.srv.dropAnswer = null;
  r.srv.failOn = (e) => (e.path.endsWith('/appAvailabilityV2') ? { status: 503, body: apiError('503', 'BUSY', 'Try again later.') } : null);
  const busy = await go(r, args(r));
  assert.equal(busy.code, 1, busy.out);
  assert.match(busy.out, /stopped at 1 countries: GET \/v1\/apps\/app-1\/appAvailabilityV2: status 503/);
  assert.equal(count(busy, 'GET', /\/appAvailabilityV2$/), 3);
  assert.equal(res.writes.length + busy.writes.length, 0);
});

test('a write answered with a server error is looked for, never sent again', async (t) => {
  const r = await rig(t);
  r.srv.failOn = (e) => (e.method === 'POST' && e.path === '/v1/appStoreVersions'
    ? { status: 503, body: { errors: [{ id: 'e-1', status: '503', code: 'UNAVAILABLE', title: 'Try again later.', detail: '' }] } }
    : null);
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 5 record: waited .* for a new record 1\.0\.16/);
  assert.equal(count(res, 'POST', '/v1/appStoreVersions'), 1);
});

test('a list longer than its bound stops the run instead of reading on', async (t) => {
  const r = await rig(t, (s) => {
    s.territories = Array.from({ length: 2100 }, (_, i) => {
      const code = `${LETTERS[Math.floor(i / 676) % 26]}${LETTERS[Math.floor(i / 26) % 26]}${LETTERS[i % 26]}`;
      return { id: `ta-${code}`, territory: code, available: true };
    });
  });
  // The store's list stops the run before it is held to the file, which is bounded on its own.
  writeFileSync(r.countries, 'AAA true\n');
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 1 countries: more than 40 pages/);
  assert.equal(count(res, 'GET', /\/territoryAvailabilities$/), 40);
});

test('a picture address the store gives that is not https is refused at its step before it is fetched, naming no address', async (t) => {
  const download = await rig(t);
  download.srv.files = download.srv.url;
  const saved = await go(download, args(download, '--dry-run'));
  assert.equal(saved.code, 1, saved.out);
  assert.match(saved.out, /stopped at 4 save: fetching APP_IPHONE_67\/01-old-67-a\.png: the store gave an address that is not https; not fetched/);
  assert.equal(count(saved, 'GET', /^\/image\//), 0);
  assert.ok(!saved.out.includes(download.srv.url.slice('http://'.length)), saved.out);
  const r = await rig(t);
  // Only the upload addresses: the pictures saved first come from https ones.
  r.srv.beforeWrite = (e) => {
    if (e.method === 'POST' && e.path === '/v1/appScreenshots') r.srv.files = r.srv.url;
  };
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 9 pictures: uploading APP_IPHONE_61\/01-home\.png: the store gave an address that is not https; not fetched/);
  assert.equal(count(res, 'PUT', /./), 0);
  assert.equal(count(res, 'DELETE', /./), 0);
  assert.ok(!res.out.includes(r.srv.url.slice('http://'.length)), res.out);
});

test('an upload part the store refuses stops the run, the old pictures still there', async (t) => {
  const r = await rig(t);
  r.srv.failOn = (e) => (e.method === 'PUT' ? { status: 503, body: Buffer.from('busy'), type: 'text/plain' } : null);
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 9 pictures: uploading APP_IPHONE_61\/01-home\.png: status 503/);
  assert.equal(count(res, 'DELETE', /./), 0);
});

test('a picture that cannot be fetched for the saved state stops the run before any write', async (t) => {
  const r = await rig(t);
  r.srv.failOn = (e) => (e.path.startsWith('/image/') ? { status: 404, body: Buffer.from('gone'), type: 'text/plain' } : null);
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 4 save: fetching APP_IPHONE_67\/01-old-67-a\.png: status 404/);
  assert.equal(res.writes.length, 0);
});

// The writes a run makes, in order: a run that lost an answer makes the same ones, none twice.
function writesOf(res: Result): string[] {
  return res.writes.map((q) => `${q.method} ${q.path}`);
}

// The record as a run that went through leaves it.
function assertFilled(s: Store, state: string): void {
  const v = record(s);
  assert.ok(v);
  assert.deepEqual([v.state, v.releaseType, v.buildId], [state, 'MANUAL', 'build-106']);
  assert.deepEqual(textsOf(s, v), NEW);
  assert.deepEqual(picturesOf(s, v), { APP_IPHONE_67: [md5(P67_HOME), md5(P67_CHAT)], APP_IPHONE_61: [md5(P61_HOME)] });
  assert.equal(s.reviewDetails.find((d) => d.versionId === v.id)?.notes, NOTES);
}

// A record being prepared as 1.0.17 that needs the writes a new record's run doesn't make: a rename,
// a release choice, a new set and a new order.
function preparedForEveryWrite(s: Store): void {
  const v = prepared(s);
  v.versionString = '1.0.17';
  const set = s.sets.find((x) => x.localizationId === 'loc-1016');
  assert.ok(set);
  for (const id of set.shotIds) delete s.shots[id];
  set.shotIds = [];
  addShot(s, set, '02-chat.png', P67_CHAT);
  addShot(s, set, 'old-67-a.png', OLD_67A);
  addShot(s, set, '01-home.png', P67_HOME);
}

test('a dry run over a record that needs every kind of write, a rename first, writes nothing', async (t) => {
  const r = await rig(t, preparedForEveryWrite);
  const res = await go(r, args(r, '--dry-run', '--submit'));
  assert.equal(res.code, 0, res.out);
  assert.deepEqual(writesOf(res), []);
  assert.match(res.out, /5 record: would rename 1\.0\.17 to 1\.0\.16/);
  assert.match(res.out, /11 submission: would submit for review/);
  assert.equal(r.store.versions.find((v) => v.id === 'ver-1016')?.versionString, '1.0.17');
});

// An answer to a write that came and cannot be read: the store may have applied the write, as when
// its answer is lost.
const UNREADABLE: [string, Reply][] = [
  ['not JSON', { status: 200, body: Buffer.from('<html>busy</html>'), type: 'text/html' }],
  ['over its bound', { status: 200, body: Buffer.alloc(8 * 2 ** 20 + 1) }],
];

test('a lost answer to any write, or one that cannot be read, is looked for, and nothing is sent twice', async (t) => {
  type Drop = [string, RegExp, ((e: Entry) => boolean)?];
  const worlds: { edit: (s: Store) => unknown; extra: string[]; state: string; drops: Drop[] }[] = [
    {
      edit: () => {}, extra: ['--submit'], state: 'WAITING_FOR_REVIEW',
      drops: [
        ['POST', /^\/v1\/appStoreVersions$/], ['PATCH', /\/relationships\/build$/], ['PATCH', /^\/v1\/appStoreVersionLocalizations\//],
        ['PATCH', /^\/v1\/appScreenshots\//], ['DELETE', /^\/v1\/appScreenshots\//], ['DELETE', /^\/v1\/appScreenshotSets\//],
        ['PATCH', /^\/v1\/appStoreReviewDetails\//], ['POST', /^\/v1\/reviewSubmissions$/], ['POST', /^\/v1\/reviewSubmissionItems$/],
        ['PATCH', /^\/v1\/reviewSubmissions\//],
      ],
    },
    {
      edit: preparedForEveryWrite, extra: [], state: 'PREPARE_FOR_SUBMISSION',
      drops: [
        ['PATCH', /^\/v1\/appStoreVersions\/[^/]+$/, (e) => 'versionString' in e.body.data.attributes],
        ['PATCH', /^\/v1\/appStoreVersions\/[^/]+$/, (e) => 'releaseType' in e.body.data.attributes],
        ['POST', /^\/v1\/appScreenshotSets$/], ['PATCH', /\/relationships\/appScreenshots$/],
      ],
    },
  ];
  for (const w of worlds) {
    const clean = await rig(t, w.edit);
    const want = await go(clean, args(clean, ...w.extra));
    assert.equal(want.code, 0, want.out);
    assertFilled(clean.store, w.state);
    for (const [method, where, also] of w.drops) {
      for (const [how, reply] of [['lost', null], ...UNREADABLE] as const) {
        const r = await rig(t, w.edit);
        const picked = (e: Entry) => e.method === method && where.test(e.path) && (!also || also(e));
        if (reply) r.srv.replaceAnswer = (e) => (picked(e) ? reply : null);
        else r.srv.dropAnswer = picked;
        const res = await go(r, args(r, ...w.extra));
        assert.equal(res.code, 0, `${method} ${where}, ${how}:\n${res.out}`);
        assert.match(res.out, /no answer to/);
        assert.deepEqual(writesOf(res), writesOf(want), `${method} ${where}, ${how}`);
        assertFilled(r.store, w.state);
      }
    }
  }
});

test('a lost answer while a picture is reserved or uploaded, or a reservation answered empty or unreadably, stops the run; the next run removes the half-made one and finishes', async (t) => {
  const reserving = /stopped at 9 pictures: no answer while reserving APP_IPHONE_61\/01-home\.png/;
  const cases: [string, RegExp, RegExp, Reply | null][] = [
    ['POST', /^\/v1\/appScreenshots$/, reserving, null],
    ['PUT', /^\/upload\//, /stopped at 9 pictures: no answer uploading APP_IPHONE_61\/01-home\.png/, null],
    ...[{ status: 201 }, ...UNREADABLE.map(([, reply]) => reply)].map((reply): [string, RegExp, RegExp, Reply] => ['POST', /^\/v1\/appScreenshots$/, reserving, reply]),
  ];
  for (const [method, where, why, reply] of cases) {
    const r = await rig(t);
    const picked = (e: Entry) => e.method === method && where.test(e.path);
    if (reply) r.srv.replaceAnswer = (e) => (picked(e) ? reply : null);
    else r.srv.dropAnswer = picked;
    const first = await go(r, args(r));
    assert.equal(first.code, 1, first.out);
    assert.match(first.out, why);
    assert.equal(count(first, 'DELETE', /./), 0);
    r.clock.t += 60_000;
    const again = await go(r, args(r));
    assert.equal(again.code, 0, again.out);
    assertFilled(r.store, 'PREPARE_FOR_SUBMISSION');
  }
});

// -- the live version's demo sign-in, said before the record step ---------------------------------

// The run's one line about the live version's demo sign-in, and whether it came after step 3 and
// before the record step.
function liveSignIn(res: Result): { lines: string[]; placed: boolean } {
  const all = res.out.split('\n');
  const at = all.findIndex((l) => l.startsWith("live version's demo sign-in:"));
  const after3 = all.findLastIndex((l) => l.startsWith('3 in flight'));
  const record = all.findIndex((l) => l.startsWith('5 record'));
  return { lines: all.filter((l) => l.startsWith("live version's demo sign-in:")), placed: after3 >= 0 && after3 < at && at < record };
}

test("every run says whether the live version's demo sign-in is set, never what it is, and stops on none of it", async (t) => {
  const liveDetail = (s: Store) => {
    const d = s.reviewDetails.find((x) => x.versionId === 'ver-live');
    assert.ok(d);
    return d;
  };
  const worlds: [string, (s: Store) => unknown, string][] = [
    ['both set', () => {}, 'name set yes, password set yes'],
    ['password empty', (s) => { liveDetail(s).demoAccountPassword = ''; }, 'name set yes, password set no'],
    ['name empty', (s) => { liveDetail(s).demoAccountName = ''; }, 'name set no, password set yes'],
    ['no review details', (s) => { s.reviewDetails = []; }, 'no review details'],
    ['no review details, answered 404', (s) => { s.reviewDetails = []; s.emptyAs = '404'; }, 'no review details'],
  ];
  for (const [name, edit, said] of worlds) {
    const r = await rig(t, edit);
    const res = await go(r, args(r, '--dry-run'));
    assert.equal(res.code, 0, `${name}:\n${res.out}`);
    assert.deepEqual(liveSignIn(res), { lines: [`live version's demo sign-in: ${said}`], placed: true }, `${name}:\n${res.out}`);
    assert.ok(!res.out.includes(DEMO_NAME) && !res.out.includes(DEMO_PASSWORD), res.out);
  }

  // A run that writes says it too, and goes on: the record's own sign-in is what counts.
  const r = await rig(t, (s) => { prepared(s); liveDetail(s).demoAccountPassword = ''; });
  const res = await go(r, args(r));
  assert.equal(res.code, 0, res.out);
  assert.deepEqual(liveSignIn(res), { lines: ["live version's demo sign-in: name set yes, password set no"], placed: true }, res.out);
  assert.ok(!res.out.includes(DEMO_NAME) && !res.out.includes(DEMO_PASSWORD), res.out);

  // Nothing on sale: there is no live version to read.
  const none = await rig(t, (s) => { s.versions[0].state = 'REMOVED_FROM_SALE'; });
  const quiet = await go(none, ['--version', '1.0.16', '--build', '106', '--countries', none.countries, '--key', none.keyPath, '--dry-run']);
  assert.equal(quiet.code, 0, quiet.out);
  assert.deepEqual(liveSignIn(quiet), { lines: ["live version's demo sign-in: no version on sale"], placed: true }, quiet.out);
});

test('an app with no availability on the store stops at the countries step, named, before any write', async (t) => {
  for (const emptyAs of ['null', '404'] as const) {
    const r = await rig(t, (s) => { s.availability = null; s.emptyAs = emptyAs; });
    const res = await go(r, args(r));
    assert.equal(res.code, 1, `${emptyAs}:\n${res.out}`);
    assert.match(res.out, /stopped at 1 countries: the app has no availability on the store/, emptyAs);
    assert.equal(res.writes.length, 0);
  }
});

// -- what the store's answers may not carry -------------------------------------------------------

test("a display type of another shape in the store's answer stops the run, named, before it touches a path; nothing is written outside the saved folder, in a dry run too", async (t) => {
  for (const extra of [['--dry-run'], []]) {
    const r = await rig(t, (s) => {
      const set = s.sets.find((x) => x.displayType === 'APP_IPHONE_65');
      assert.ok(set);
      set.displayType = '../../x';
    });
    const res = await go(r, args(r, ...extra));
    assert.equal(res.code, 1, `${extra}:\n${res.out}`);
    assert.match(res.out, /stopped at 4 save: the store named a display type of another shape; not used/);
    assert.ok(!existsSync(path.join(r.home, '.appstoreconnect', 'x')), 'a picture was written outside the saved folder');
    assert.ok(!res.out.includes('../../x'), res.out);
    assert.equal(res.writes.length, 0);
  }
});

test('an answer longer than its bound stops the run, named, before it is all read: from the store, with or without its length said, and a picture fetched for the saved state', async (t) => {
  // Over 8 MB: far more than any page the script asks for.
  const big = Buffer.from(JSON.stringify({ data: [], pad: 'x'.repeat(8 * 2 ** 20) }));
  for (const chunked of [false, true]) {
    const r = await rig(t);
    r.srv.failOn = (e) => (e.path.endsWith('/territoryAvailabilities') ? { status: 200, body: big, chunked } : null);
    const res = await go(r, args(r));
    assert.equal(res.code, 1, `chunked ${chunked}:\n${res.out}`);
    assert.match(res.out, /stopped at 1 countries: GET \/v2\/appAvailabilities\/availability-1\/territoryAvailabilities: the answer is over 8 MB; not read/);
    assert.equal(count(res, 'GET', /\/territoryAvailabilities$/), 1);
  }
  const r = await rig(t);
  r.srv.failOn = (e) => (e.path.startsWith('/image/') ? { status: 200, body: Buffer.alloc(30 * 2 ** 20 + 1), type: 'image/png' } : null);
  const res = await go(r, args(r, '--dry-run'));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 4 save: fetching APP_IPHONE_67\/01-old-67-a\.png: the answer is over 30 MB; not read/);
  assert.ok(!existsSync(path.join(r.home, '.appstoreconnect', 'saved', '1.0.16-20261225T080000Z', 'APP_IPHONE_67')));
});

test('a page with more rows than any query asks for stops the run, named', async (t) => {
  const r = await rig(t);
  const rows = Array.from({ length: 201 }, (_, i) => ({
    type: 'territoryAvailabilities', id: `ta-${i}`, attributes: { available: true }, relationships: { territory: { data: { type: 'territories', id: `T${i}` } } },
  }));
  r.srv.failOn = (e) => (e.path.endsWith('/territoryAvailabilities') ? { status: 200, body: { data: rows, links: { self: `${r.srv.url}${e.path}` } } } : null);
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 1 countries: more than 200 rows in a page at \/v2\/appAvailabilities\/availability-1\/territoryAvailabilities/);
});

test('a picture reserved with more upload parts than any picture needs stops the run before any part is sent, the old pictures still there', async (t) => {
  const r = await rig(t);
  r.srv.failOn = (e) => {
    if (e.method !== 'POST' || e.path !== '/v1/appScreenshots') return null;
    const uploadOperations = Array.from({ length: 51 }, (_, i) => ({
      method: 'PUT', url: `${r.srv.url}/upload/shot-many/${i}`, offset: i, length: 1, requestHeaders: [{ name: 'Content-Type', value: 'image/png' }],
    }));
    return { status: 201, body: { data: { type: 'appScreenshots', id: 'shot-many', attributes: { uploadOperations } } } };
  };
  const res = await go(r, args(r));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /stopped at 9 pictures: the store asked for 51 upload parts for APP_IPHONE_61\/01-home\.png; it takes at most 50/);
  assert.equal(count(res, 'PUT', /./), 0);
  assert.equal(count(res, 'DELETE', /./), 0);
});

test("the store's text is printed without control characters, its spaces kept: Apple's error, a version's name, a text that stands", async (t) => {
  // C0 but the line ends the script itself prints, DEL and C1: ESC and CSI start a terminal's commands.
  const control = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
  const error = await rig(t);
  error.srv.failOn = (e) => (e.method === 'PATCH' && e.path.startsWith('/v1/appStoreVersionLocalizations/')
    ? { status: 409, body: { errors: [{ id: 'e-1', status: '409', code: 'ENTITY_ERROR\u001b[2J', title: '\u001b[31mAn attribute value is invalid.\u001b[0m\u009b2J', detail: '' }] } }
    : null);
  const refused = await go(error, args(error));
  assert.equal(refused.code, 1, refused.out);
  assert.ok(refused.out.includes('code ENTITY_ERROR[2J, title [31mAn attribute value is invalid.[0m2J'), refused.out);
  assert.doesNotMatch(refused.out, control);

  const named = await rig(t, (s) => { s.versions.push({ id: 'ver-other', versionString: '1.0.20\u001b]0;owned\u0007', state: 'WAITING_FOR_REVIEW', releaseType: 'MANUAL', buildId: 'build-107' }); });
  const busy = await go(named, args(named));
  assert.equal(busy.code, 1, busy.out);
  assert.match(busy.out, /stopped at 3 in flight: 1\.0\.20\]0;owned is WAITING_FOR_REVIEW/);
  assert.doesNotMatch(busy.out, control);

  const standing = await rig(t, (s) => {
    prepared(s);
    const l = s.localizations.find((x) => x.id === 'loc-1016');
    assert.ok(l);
    l.description = 'Prepared \u009b2J\u0085description.';
  });
  const dry = await go(standing, args(standing, '--dry-run'));
  assert.equal(dry.code, 0, dry.out);
  assert.ok(dry.out.includes('"Prepared 2Jdescription."'), dry.out);
  assert.doesNotMatch(dry.out, control);
});

// Ids the store sends go into the paths and queries of later requests: one of another shape would
// send a request somewhere else (DELETE /v1/appScreenshotSets/../appStoreVersions/ver-live is a
// DELETE of the version).
const BAD_IDS = ['../appStoreVersions/ver-live', '..', '.', '%2e%2e', 'app-1?filter=x', 'app-1#x', 'app-1&filter[app]=x', 'a\\b', 'app-1\u001b[2J', '', 'a'.repeat(129)];

test("an id of another shape in the store's answer stops the run at its step, named, before it is in any path or query, and is never printed", async (t) => {
  const control = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
  const refused = (res: Result, step: string, id: string) => {
    assert.equal(res.code, 1, `${JSON.stringify(id)}:\n${res.out}`);
    assert.ok(res.out.includes(`stopped at ${step}: the store sent an id of another shape; not used`), `${JSON.stringify(id)}:\n${res.out}`);
    if (id) assert.ok(!res.out.includes(id), res.out);
    assert.doesNotMatch(res.out, control);
  };
  // The app's id, the first the store sends: in a path, and in the queries of the builds and submissions.
  for (const id of BAD_IDS) {
    const r = await rig(t, (s) => { s.app.id = id; });
    const res = await go(r, args(r));
    refused(res, '1 countries', id);
    assert.deepEqual(res.reqs.filter((q) => q.api).map((q) => `${q.method} ${q.path}`), ['GET /v1/apps']);
  }
  // A set's id, read and then deleted: never asked for, in a dry run too.
  for (const extra of [['--dry-run'], []]) {
    const r = await rig(t, (s) => {
      const set = s.sets.find((x) => x.displayType === 'APP_IPHONE_65');
      assert.ok(set);
      set.id = BAD_IDS[0];
    });
    const res = await go(r, args(r, ...extra));
    refused(res, '4 save', BAD_IDS[0]);
    assert.equal(res.reqs.filter((q) => q.path.startsWith('/v1/appStoreVersions/ver-live/appScreenshots')).length, 0);
    assert.equal(res.writes.length, 0);
  }
  // A picture's id in the answer to its reservation, the next write's path.
  const r = await rig(t);
  r.srv.failOn = (e) => (e.method === 'POST' && e.path === '/v1/appScreenshots'
    ? { status: 201, body: { data: { type: 'appScreenshots', id: BAD_IDS[0], attributes: { uploadOperations: [] } } } }
    : null);
  const res = await go(r, args(r));
  refused(res, '9 pictures', BAD_IDS[0]);
  assert.deepEqual(res.writes.filter((q) => q.path.startsWith('/v1/appStoreVersions/ver-live')).map((q) => q.method), []);
  assert.equal(count(res, 'DELETE', /./), 0);
});

test('a set with more pictures than Apple takes stops the save, named, before any picture is fetched, in a dry run too', async (t) => {
  for (const extra of [['--dry-run'], []]) {
    const r = await rig(t, (s) => {
      const set = s.sets.find((x) => x.displayType === 'APP_IPHONE_67');
      assert.ok(set);
      for (let i = 0; i < 9; i++) addShot(s, set, `more-${i}.png`, png(1290, 2796, `more ${i}`));
    });
    const res = await go(r, args(r, ...extra));
    assert.equal(res.code, 1, `${extra}:\n${res.out}`);
    assert.match(res.out, /stopped at 4 save: the store shows 11 pictures in APP_IPHONE_67; a set takes at most 10/);
    assert.equal(count(res, 'GET', /^\/image\//), 0);
    assert.equal(res.writes.length, 0);
  }
});

test('more picture sets than Apple has display types stop the save, named, before any picture is fetched, in a dry run too', async (t) => {
  for (const extra of [['--dry-run'], []]) {
    const r = await rig(t, (s) => {
      for (let i = 0; i < 31; i++) addShot(s, addSet(s, 'loc-live', `APP_MADE_UP_${i}`), `made-up-${i}.png`, OLD_61);
    });
    const res = await go(r, args(r, ...extra));
    assert.equal(res.code, 1, `${extra}:\n${res.out}`);
    assert.match(res.out, /stopped at 4 save: the store shows 34 picture sets; Apple has 33 display types/);
    assert.equal(count(res, 'GET', /^\/image\//), 0);
    assert.equal(res.writes.length, 0);
  }
});
