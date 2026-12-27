// Submits an iPhone version to the App Store: `node mobile/scripts/submit-ios.ts --help`.
//
// Each step reads the store, writes only what differs and reads it back before the next, so a run
// can be repeated; the first refusal stops the run and names its step. Design:
// docs/plans/2026-12-25-ios-submit-script-design.md; how to run it: mobile/RELEASE.md, "Submitting".
//
// Plain Node 24 runs this file and strips its types, so it holds only erasable TypeScript, and it has
// no dependency: fetch, and node:crypto signs the ES256 token.
import { createHash, createPrivateKey, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

// The one address the token is ever sent to. No flag or variable changes it: the cases hand run()
// their stand-in's address instead.
const STORE = 'https://api.appstoreconnect.apple.com';
const BUNDLE_ID = 'ai.autonomous.harness.ios';
const LOCALE = 'en-US';
// Apple takes tokens of up to 20 minutes; a new one is made a minute before this one runs out.
const TOKEN_LIFE_S = 15 * 60;
const REQUEST_TIMEOUT_MS = 120_000;
// 2,000 rows at 50 a page: far above any list this app has, and still a bound.
const MAX_PAGES = 40;
// The most any query here asks for (limit=200); a page's included rows, one include a row, as many.
const MAX_PAGE_ROWS = 200;
// A page of 200 rows, each text at Apple's limit, is well under 1 MB: 8 MB is room to spare, and
// still a bound on what one answer can hold in memory.
const MAX_ANSWER_BYTES = 8 * 2 ** 20;
// The largest display type's pixels, uncompressed with alpha, are 1290 x 2796 x 4 = 14.4 MB, which
// a PNG of it doesn't pass: twice that is room to spare.
const MAX_PICTURE_BYTES = 30 * 2 ** 20;
// About 200 territories at a row of up to 80 characters each, comments and all.
const MAX_COUNTRIES_BYTES = 16 * 2 ** 10;
// A .p8 is a PEM of about 250 bytes and the release .env a few lines: 8 KB is room for either.
const MAX_CREDENTIAL_BYTES = 8 * 2 ** 10;
// A picture is at most MAX_PICTURE_BYTES, and Apple's parts are megabytes each.
const MAX_UPLOAD_PARTS = 50;
const WAIT = { intervalMs: 2_000, limitMs: 300_000 };
// A read that gets no answer, 429 or a server error is tried again, at most this many times in all,
// the pause growing by WAIT.intervalMs each time. A write never is: the look after it decides.
const READ_TRIES = 3;

const SIZES: Record<string, [number, number]> = { APP_IPHONE_67: [1290, 2796], APP_IPHONE_61: [1179, 2556] };
const MAX_PICTURES = 10; // Apple's limit for one display type
// Apple's ScreenshotDisplayType names 33, and a localization holds one set of each.
const DISPLAY_TYPES = 33;
const TEXT_FILES = { description: 'description.txt', keywords: 'keywords.txt', promotionalText: 'promotional.txt', whatsNew: 'whats-new.txt' };
type TextKey = keyof typeof TEXT_FILES;
const NOTES_FILE = 'notes.txt';
// App Store Connect Help ("Platform version information", "App Review information"): keywords and
// the review notes are counted in bytes, the other texts in characters.
const LIMITS: Record<TextKey | 'notes', [number, 'characters' | 'bytes']> = {
  description: [4000, 'characters'], keywords: [100, 'bytes'], promotionalText: [170, 'characters'],
  whatsNew: [4000, 'characters'], notes: [4000, 'bytes'],
};

// A version in one of these is with Apple, or approved and not yet on sale: the run stops, and never
// cancels or releases it.
const IN_FLIGHT = new Set([
  'READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'WAITING_FOR_EXPORT_COMPLIANCE', 'ACCEPTED',
  'PENDING_APPLE_RELEASE', 'PENDING_DEVELOPER_RELEASE', 'PROCESSING_FOR_DISTRIBUTION',
]);
// The states in which a version can still be filled in: "being prepared".
const EDITABLE = new Set(['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY']);
const ON_SALE = 'READY_FOR_DISTRIBUTION';

const USAGE = `Submits an iPhone version to the App Store, step by step, each step read back.

node mobile/scripts/submit-ios.ts --version 1.0.16 --build 106 --countries <file> --key <.p8> \\
  [--texts <folder>] [--pictures <folder>] [--release-when-approved] [--submit] [--dry-run]

  --countries   rows of "<territory> <true|false>", every territory; blank and # lines skipped
  --key         the API key's .p8, mode 600; ASC_KEY_ID and ASC_ISSUER_ID come from the
                environment or ~/.appstoreconnect/harness-release.env
  --texts       description.txt keywords.txt promotional.txt whats-new.txt notes.txt, UTF-8; a
                missing file leaves that text, an empty one is refused; notes.txt goes whole
  --pictures    one folder per display type (APP_IPHONE_67, APP_IPHONE_61), pictures in name
                order, 2 before 10; it takes the place of every set on the version
  --release-when-approved   AFTER_APPROVAL for this version; MANUAL without it
  --submit      after the last line, send the version for review; without it the run stops there
  --dry-run     read the store only, and say what each step would do; the store's state is
                saved on this computer as in a run

The demo sign-in is only read: set it on the version's App Review Information yourself.`;

export type Options = {
  baseUrl: string;
  home: string;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
  now?: () => number;
  wait?: { intervalMs: number; limitMs: number };
};

type Args = {
  version: string;
  build: string;
  countries: string;
  key: string;
  texts?: string;
  pictures?: string;
  releaseWhenApproved: boolean;
  submit: boolean;
  dryRun: boolean;
};

// JSON:API resources as the store sends them; only the fields read here are relied on.
type Resource = { type: string; id: string; attributes?: any; relationships?: any };
type Picture = { name: string; bytes: Buffer; md5: string; width: number; height: number };
type Creds = { keyId: string; issuerId: string; key: KeyObject };

// A path and query on the store, built only by route.
class Route {
  where: string;
  constructor(where: string) {
    this.where = where;
  }
}

// The store's ids go into the paths and queries of later requests, and one of another shape ('../x',
// '%2e%2e', '?', '#') would send a request somewhere else: a set's id of '../appStoreVersions/<id>'
// turns its DELETE into one of a version. So every value a path holds goes through here, and the
// client takes no other path. A value starts with a letter or digit, so it is never a '.' or '..'
// segment; the dots of a build number or the bundle id may follow.
const VALUE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,127}$/;

function route(parts: TemplateStringsArray, ...values: unknown[]): Route {
  if (!values.every((v) => typeof v === 'string' && VALUE.test(v))) stop('the store sent an id of another shape; not used');
  return new Route(String.raw(parts, ...values));
}

type Api = {
  get(where: Route): Promise<{ data: any; included?: Resource[] }>;
  all(where: Route): Promise<{ data: Resource[]; included: Resource[] }>;
  one(where: Route): Promise<Resource | null>;
  write(method: string, where: Route, body?: unknown): Promise<{ data: any } | null>;
};

type Ctx = {
  api: Api;
  log: (line: string) => void;
  at: { step: string };
  dry: boolean;
  wait: { intervalMs: number; limitMs: number };
  // The steps a dry run read on past, each of which would stop the run itself.
  problems: string[];
};

// A refusal. Its message is printed as it stands, so it is built only from what may be printed:
// never the key, its ids, the token, the notes or the demo sign-in.
class Stop extends Error {}
// A wrong command line: the usage follows it.
class Usage extends Error {}
// A write that got no answer: the store may or may not have applied it.
class Lost extends Error {}

function stop(why: string): never {
  throw new Stop(why);
}

// A refusal that a dry run notes and reads on past, so that one dry run shows every step; the run
// itself stops there.
function problem(ctx: Ctx, why: string): void {
  if (!ctx.dry) stop(why);
  ctx.problems.push(ctx.at.step);
  ctx.log(`${ctx.at.step}: would stop: ${why}`);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function run(argv: string[], opts: Options): Promise<number> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const at = { step: 'start' };
  try {
    let args: Args | 'help';
    try {
      args = parse(argv);
    } catch (e) {
      if (!(e instanceof Usage)) throw e;
      log(`${e.message}\n\n${USAGE}`);
      return 2;
    }
    if (args === 'help') {
      log(USAGE);
      return 0;
    }
    at.step = 'key';
    const creds = credentials(args.key, opts.home, opts.env ?? {});
    const wait = opts.wait ?? WAIT;
    const ctx: Ctx = { api: client(opts.baseUrl, creds, opts.now ?? Date.now, args.dryRun, wait.intervalMs), log, at, dry: args.dryRun, wait, problems: [] };
    await submitVersion(ctx, args, opts.home, opts.now ?? Date.now);
    return 0;
  } catch (e) {
    if (e instanceof Stop) {
      log(`stopped at ${at.step}: ${e.message}`);
      return 1;
    }
    // Anything else may carry text from an answer, so only its kind is printed.
    log(`stopped at ${at.step}: unexpected ${(e as Error)?.name ?? 'error'}`);
    return 1;
  }
}

const OPTIONS = {
  version: { type: 'string' }, build: { type: 'string' }, countries: { type: 'string' }, key: { type: 'string' },
  texts: { type: 'string' }, pictures: { type: 'string' }, 'release-when-approved': { type: 'boolean' },
  submit: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean' },
} as const;

// Node's own refusals quote the argument, and an argument can be a key's path (AuthKey_<id>.p8, as a
// pattern that matches two files gives), so each refusal here names only its place.
function parse(argv: string[]): Args | 'help' {
  const { values, tokens } = parseArgs({ args: argv, strict: false, allowPositionals: true, tokens: true, options: OPTIONS });
  for (const token of tokens) {
    const at = `argument ${token.index + 1}`;
    if (token.kind !== 'option' || !Object.hasOwn(OPTIONS, token.name)) throw new Usage(`${at} is not an option this script takes`);
    const type = OPTIONS[token.name as keyof typeof OPTIONS].type;
    if (type === 'boolean' && token.value !== undefined) throw new Usage(`${at} takes no value`);
    if (type === 'string' && (token.value === undefined || token.value.startsWith('-'))) throw new Usage(`${at} takes a value`);
  }
  if (values.help) return 'help';
  // Both go into the store's query strings, so only their plain shapes pass.
  if (!/^\d+(\.\d+){0,2}$/.test(values.version ?? '')) throw new Usage('--version takes a version such as 1.0.16');
  if (!/^\d+(\.\d+){0,2}$/.test(values.build ?? '')) throw new Usage('--build takes a build number such as 106');
  if (!values.countries) throw new Usage('--countries is required');
  if (!values.key) throw new Usage("--key is required: the path to the API key's .p8");
  return {
    version: values.version as string, build: values.build as string, countries: values.countries as string, key: values.key as string,
    texts: values.texts as string | undefined, pictures: values.pictures as string | undefined, releaseWhenApproved: values['release-when-approved'] === true,
    submit: values.submit === true, dryRun: values['dry-run'] === true,
  };
}

// The key as release-ios.sh finds it: the ids from the environment or the release .env, the .p8 from
// the path given. The path is never printed: it usually carries the key's id (AuthKey_<id>.p8).
function credentials(keyPath: string, home: string, env: Record<string, string | undefined>): Creds {
  let mode: number;
  try {
    mode = statSync(keyPath).mode;
  } catch {
    stop('no key file at the path --key gives');
  }
  if (mode & 0o077) stop('the key file is open to group or others: chmod 600 it');
  small(keyPath, 'the key file');
  let keyId = env.ASC_KEY_ID;
  let issuerId = env.ASC_ISSUER_ID;
  const file = path.join(home, '.appstoreconnect', 'harness-release.env');
  if ((!keyId || !issuerId) && existsSync(file)) {
    small(file, '~/.appstoreconnect/harness-release.env');
    const vars = envFile(readFileSync(file, 'utf8'));
    keyId = vars.ASC_KEY_ID;
    issuerId = vars.ASC_ISSUER_ID;
  }
  if (!keyId || !issuerId) stop('ASC_KEY_ID and ASC_ISSUER_ID are in neither the environment nor ~/.appstoreconnect/harness-release.env');
  let key: KeyObject;
  try {
    key = createPrivateKey(readFileSync(keyPath));
  } catch {
    stop('the key file is not a private key');
  }
  return { keyId, issuerId, key };
}

// Both files are read whole, so each is held first to a plain file of at most MAX_CREDENTIAL_BYTES.
function small(file: string, what: string): void {
  const size = plainFileSize(file, what);
  if (size > MAX_CREDENTIAL_BYTES) stop(`${what} is ${size} bytes, more than ${MAX_CREDENTIAL_BYTES / 2 ** 10} KB; not read`);
}

// The .env is a shell file release-ios.sh sources; only its two plain assignments are read here.
function envFile(text: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^\s*(?:export\s+)?(ASC_KEY_ID|ASC_ISSUER_ID)=(["']?)([^"'\s]*)\2\s*$/.exec(line);
    if (m) vars[m[1]] = m[3];
  }
  return vars;
}

function jwt(c: Creds, iat: number, exp: number): string {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const signed = `${part({ alg: 'ES256', kid: c.keyId, typ: 'JWT' })}.${part({ iss: c.issuerId, iat, exp, aud: 'appstoreconnect-v1' })}`;
  return `${signed}.${sign('sha256', Buffer.from(signed), { key: c.key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

// The store's text as it may be printed: without control characters (C0, DEL and C1), as ESC and CSI
// start a terminal's commands and a line end would start a line this script never wrote. Every print
// of the store's text goes through it but the values already held to a fixed list or shape.
function plain(value: unknown): string {
  return String(value).replace(/\p{Cc}/gu, '');
}

// Apple's error answers are printed as status, code and title only: a detail can quote what was sent.
function appleError(status: number, text: string): string {
  let errors: { code?: unknown; title?: unknown }[] = [];
  try {
    errors = JSON.parse(text).errors ?? [];
  } catch {
    // Not JSON: the status says enough.
  }
  return [`status ${status}`, ...errors.slice(0, 3).map((e) => `code ${plain(e.code)}, title ${plain(e.title)}`)].join('; ');
}

// An answer's body, read as it comes so that one past its bound stops the run before it is all in
// memory; a length said up front past the bound stops it before any of it is read.
async function readBounded(res: Response, max: number, what: string): Promise<Buffer> {
  const over = `${what}: the answer is over ${max / 2 ** 20} MB; not read`;
  if (Number(res.headers.get('content-length')) > max) {
    await res.body?.cancel();
    stop(over);
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop by the stop cancels the rest of the body.
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > max) stop(over);
    parts.push(part);
  }
  return Buffer.concat(parts);
}

function client(baseUrl: string, creds: Creds, now: () => number, dry: boolean, pauseMs: number): Api {
  let token = '';
  let exp = 0;
  const bearer = () => {
    const t = Math.floor(now() / 1000);
    if (t >= exp - 60) {
      exp = t + TOKEN_LIFE_S;
      token = jwt(creds, t, exp);
    }
    return token;
  };
  const urlOf = (where: Route) => `${baseUrl}${where.where}`;
  // A next link is the store's own: its path is printed as it was asked for, encoded, never raw.
  const pathOf = (url: string) => new URL(url).pathname;
  async function call(method: string, url: string, body?: unknown, emptyIf404 = false): Promise<any> {
    // The token goes to the store's own address only, whatever a next link names.
    if (!url.startsWith(`${baseUrl}/`)) stop('the store pointed at another address; not followed');
    const name = `${method} ${pathOf(url)}`;
    // Each step keeps a dry run from writing; this holds it should one step not.
    if (dry && method !== 'GET') stop(`a dry run went to send ${name}; nothing was sent`);
    let res: Response | undefined;
    let text = '';
    const tries = method === 'GET' ? READ_TRIES : 1;
    for (let i = 1; i <= tries; i++) {
      if (i > 1) await sleep(pauseMs * (i - 1));
      try {
        res = await fetch(url, {
          method,
          headers: { authorization: `Bearer ${bearer()}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          body: body === undefined ? undefined : JSON.stringify(body),
          // A redirect would carry a write's body (the notes) elsewhere: it is a refusal, not followed.
          redirect: 'manual',
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        text = (await readBounded(res, MAX_ANSWER_BYTES, name)).toString('utf8');
      } catch (e) {
        // A write the store took and answered past the bound may have been applied: like no answer,
        // the look decides.
        if (e instanceof Stop && (method === 'GET' || !res?.ok)) throw e;
        if (method !== 'GET') throw new Lost(name);
        res = undefined;
        continue;
      }
      if (res.status !== 429 && res.status < 500) break;
    }
    if (!res) return stop(`no answer to ${name} in ${tries} tries`);
    // A server error may come after the write was applied: like no answer, the look decides.
    if (res.status >= 500 && method !== 'GET') throw new Lost(name);
    if (emptyIf404 && res.status === 404) return { data: null };
    if (!res.ok) stop(`${name}: ${appleError(res.status, text)}`);
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      // A write it answers so may have been applied: like no answer, the look decides.
      if (method !== 'GET') throw new Lost(name);
      // A parse error quotes what it read, so it is not passed on.
      return stop(`${name}: the answer is not JSON`);
    }
  }
  return {
    get: (where) => call('GET', urlOf(where)),
    async all(where) {
      const data: Resource[] = [];
      const included: Resource[] = [];
      const first = urlOf(where);
      let next: string | undefined = first;
      for (let i = 0; next; i++) {
        if (i === MAX_PAGES) stop(`more than ${MAX_PAGES} pages at ${pathOf(first)}`);
        const doc = await call('GET', next);
        if (doc.data.length > MAX_PAGE_ROWS || (doc.included?.length ?? 0) > MAX_PAGE_ROWS) stop(`more than ${MAX_PAGE_ROWS} rows in a page at ${pathOf(first)}`);
        data.push(...doc.data);
        included.push(...(doc.included ?? []));
        next = doc.links?.next;
      }
      return { data, included };
    },
    // A to-one with nothing in it: the docs don't say whether the store answers data null or 404,
    // so both read as none.
    one: async (where) => (await call('GET', urlOf(where), undefined, true))?.data ?? null,
    write: (method, where, body) => call(method, urlOf(where), body),
  };
}

// A bounded wait with a name: looks until the store shows what was written, and says what it waited
// for when it gives up. The store can take a while to show its own writes.
async function waitFor<V>(ctx: Ctx, what: string, look: () => Promise<V | undefined>): Promise<V> {
  const { intervalMs, limitMs } = ctx.wait;
  const looks = Math.max(1, Math.ceil(limitMs / intervalMs));
  for (let i = 0; i < looks; i++) {
    if (i) await sleep(intervalMs);
    const seen = await look();
    if (seen !== undefined) return seen;
  }
  return stop(`waited ${limitMs / 1000} s for ${what}; the store doesn't show it`);
}

// One write, then the wait until the store shows it. A write with no answer is not a failure: the
// store may have applied it, so the same look decides, and nothing is sent twice.
async function change<V>(ctx: Ctx, what: string, write: () => Promise<unknown>, look: () => Promise<V | undefined>): Promise<V> {
  try {
    await write();
  } catch (e) {
    if (!(e instanceof Lost)) throw e;
    ctx.log(`  no answer to ${e.message}; looking for ${what} before anything else`);
  }
  return waitFor(ctx, what, look);
}

const yes = (seen: boolean): true | undefined => (seen ? true : undefined);

// -- inputs ---------------------------------------------------------------------------------------

// The file names every territory, so one the store adds later is a difference to look at, not a
// default nobody chose.
function readCountries(file: string): Map<string, boolean> {
  const size = plainFileSize(file, 'the countries file');
  if (size > MAX_COUNTRIES_BYTES) stop(`the countries file is ${size} bytes; one of about 200 territories is at most ${MAX_COUNTRIES_BYTES / 2 ** 10} KB; not read`);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    stop("can't read the countries file");
  }
  const rows = new Map<string, boolean>();
  for (const [i, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Z]{3})\s+(true|false)$/.exec(line);
    if (!m) stop(`line ${i + 1} is not "<territory> <true|false>"`);
    if (rows.has(m[1])) stop(`${m[1]} is twice in the file`);
    rows.set(m[1], m[2] === 'true');
  }
  if (!rows.size) stop('the file names no territory');
  return rows;
}

// A local file is read whole, so it is held first to a plain file (a link followed) and its size
// given for its bound: a device or a pipe says it holds 0 bytes, and /dev/zero never ends.
function plainFileSize(file: string, what: string): number {
  const st = statSync(file, { throwIfNoEntry: false });
  if (!st) stop(`can't read ${what}`);
  if (!st.isFile()) stop(`${what} is not a plain file; not read`);
  return st.size;
}

// In the order a person sees in a folder: 2 before 10.
function visible(dir: string, what: string): string[] {
  try {
    return readdirSync(dir).filter((name) => !name.startsWith('.')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  } catch {
    return stop(`can't read ${what}`);
  }
}

// A text's length in the unit Apple counts it in.
function lengthOf(k: TextKey | 'notes', text: string): number {
  return LIMITS[k][1] === 'bytes' ? Buffer.byteLength(text) : [...text].length;
}

const measure = (k: TextKey | 'notes', text: string): string => `${lengthOf(k, text)} of ${LIMITS[k][0]} ${LIMITS[k][1]}`;

// A text file is refused here, before the store is asked anything, when Apple would refuse it later
// or it would wipe a text: empty, longer than Apple takes, or not UTF-8. A byte order mark is not
// part of the text, CRLF goes as LF, and blank space and newlines at its end are dropped.
function readText(dir: string, k: TextKey | 'notes', file: string): string | undefined {
  const p = path.join(dir, file);
  if (!existsSync(p)) return undefined;
  // A file is read whole, so its size is held first to eight bytes for each unit of its limit: a
  // character is at most four in UTF-8 and a CRLF two, with room for blank space at its end.
  const [max, unit] = LIMITS[k];
  const size = plainFileSize(p, file);
  if (size > 8 * max) stop(`${file} is ${size} bytes on disk, more than a text of at most ${max} ${unit} can be; not read`);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(p));
  } catch {
    stop(`${file} is not UTF-8`);
  }
  text = text.replace(/\r\n?/g, '\n').trimEnd();
  if (!text) stop(`${file} is empty; leave the file out to keep the text as it stands`);
  if (lengthOf(k, text) > max) stop(`${file} is ${lengthOf(k, text)} ${unit}; Apple takes at most ${max}`);
  return text;
}

function readTexts(dir: string): { texts: Partial<Record<TextKey, string>>; notes?: string } {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) stop("can't read the texts folder");
  // A misspelt name would leave its text as it stands without a word.
  const known = [...Object.values(TEXT_FILES), NOTES_FILE];
  const unknown = visible(dir, 'the texts folder').find((name) => !known.includes(name));
  if (unknown) stop(`${unknown} is not a text this script knows: ${known.join(', ')}`);
  const texts: Partial<Record<TextKey, string>> = {};
  for (const [key, file] of Object.entries(TEXT_FILES)) {
    const text = readText(dir, key as TextKey, file);
    if (text !== undefined) texts[key as TextKey] = text;
  }
  return { texts, notes: readText(dir, 'notes', NOTES_FILE) };
}

// The size from a PNG's IHDR chunk, and whether it has transparency: colour types 4 and 6 carry an
// alpha channel, and a tRNS chunk (before the image data) makes other types transparent.
function pngHead(b: Buffer): { width: number; height: number; transparent: boolean } | null {
  const isPng = b.length >= 26 && b.readUInt32BE(0) === 0x89504e47 && b.toString('latin1', 12, 16) === 'IHDR';
  if (!isPng) return null;
  let transparent = b[25] === 4 || b[25] === 6;
  for (let at = 8; !transparent && at + 8 <= b.length; at += 12 + b.readUInt32BE(at)) {
    const type = b.toString('latin1', at + 4, at + 8);
    if (type === 'IDAT' || type === 'IEND') break;
    transparent = type === 'tRNS';
  }
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), transparent };
}

// Every picture is checked here, before the store is asked anything: a wrong size or transparency
// (Apple takes none) is refused before any upload.
function readPictures(dir: string): Map<string, Picture[]> {
  const sets = new Map<string, Picture[]>();
  for (const type of visible(dir, 'the pictures folder')) {
    if (!Object.hasOwn(SIZES, type)) stop(`${type} is not a display type: ${Object.keys(SIZES).join(' or ')}`);
    const [width, height] = SIZES[type];
    const names = visible(path.join(dir, type), type);
    if (!names.length) stop(`${type} holds no picture`);
    if (names.length > MAX_PICTURES) stop(`${type} holds ${names.length} pictures; it takes at most ${MAX_PICTURES}`);
    sets.set(type, names.map((name) => {
      // A picture is read whole: one past what any display type's PNG can be is refused before that.
      const file = path.join(dir, type, name);
      if (plainFileSize(file, `${type}/${name}`) > MAX_PICTURE_BYTES) stop(`${type}/${name} is over ${MAX_PICTURE_BYTES / 2 ** 20} MB; not read`);
      const bytes = readFileSync(file);
      const size = /\.png$/i.test(name) ? pngHead(bytes) : null;
      if (!size) stop(`${type}/${name} is not a PNG`);
      if (size.transparent) stop(`${type}/${name} has transparency; Apple takes none`);
      if (size.width !== width || size.height !== height) stop(`${type}/${name} is ${size.width} x ${size.height}; ${type} takes ${width} x ${height}`);
      return { name, bytes, md5: createHash('md5').update(bytes).digest('hex'), width, height };
    }));
  }
  if (!sets.size) stop('the pictures folder holds no display type folder');
  return sets;
}

// -- reads ----------------------------------------------------------------------------------------

const stateOf = (v: Resource): string => v.attributes.appVersionState;

async function versionsOf(ctx: Ctx, appId: string): Promise<Resource[]> {
  return (await ctx.api.all(route`/v1/apps/${appId}/appStoreVersions?filter[platform]=IOS&limit=200`)).data;
}

async function localizations(ctx: Ctx, versionId: string | undefined): Promise<Resource[]> {
  return versionId ? (await ctx.api.all(route`/v1/appStoreVersions/${versionId}/appStoreVersionLocalizations?limit=200`)).data : [];
}

async function localization(ctx: Ctx, versionId: string | undefined): Promise<Resource | undefined> {
  return (await localizations(ctx, versionId)).find((l) => l.attributes.locale === LOCALE);
}

// Every set is read here, and its display type names a folder of the saved state: one of another
// shape ('../..') could reach outside it, so it is refused before any use.
async function setsOf(ctx: Ctx, localizationId: string): Promise<Resource[]> {
  const sets = (await ctx.api.all(route`/v1/appStoreVersionLocalizations/${localizationId}/appScreenshotSets?limit=200`)).data;
  if (!sets.every((s) => /^[A-Z0-9_]+$/.test(String(s.attributes?.screenshotDisplayType)))) stop('the store named a display type of another shape; not used');
  return sets;
}

// A set's pictures, in the order the store shows them.
async function picturesIn(ctx: Ctx, setId: string): Promise<Resource[]> {
  return (await ctx.api.all(route`/v1/appScreenshotSets/${setId}/appScreenshots?limit=200`)).data;
}

async function reviewDetail(ctx: Ctx, versionId: string | undefined): Promise<Resource | null> {
  return versionId ? ctx.api.one(route`/v1/appStoreVersions/${versionId}/appStoreReviewDetail`) : null;
}

// A submission in any of these states is open.
async function openSubmissions(ctx: Ctx, appId: string): Promise<Resource[]> {
  return (await ctx.api.all(route`/v1/reviewSubmissions?filter[app]=${appId}&filter[platform]=IOS&filter[state]=READY_FOR_REVIEW,WAITING_FOR_REVIEW,IN_REVIEW,UNRESOLVED_ISSUES,CANCELING,COMPLETING&limit=200`)).data;
}

async function itemsOf(ctx: Ctx, submissionId: string): Promise<Resource[]> {
  return (await ctx.api.all(route`/v1/reviewSubmissions/${submissionId}/items?include=appStoreVersion&limit=200`)).data;
}

// -- the steps ------------------------------------------------------------------------------------

async function submitVersion(ctx: Ctx, a: Args, home: string, now: () => number): Promise<void> {
  const { api, log } = ctx;
  // The inputs first: a bad file is refused before the store is asked anything.
  ctx.at.step = '1 countries';
  const countries = readCountries(a.countries);
  ctx.at.step = '8 texts';
  const { texts, notes } = a.texts ? readTexts(a.texts) : { texts: {}, notes: undefined };
  ctx.at.step = '9 pictures';
  const pictures = a.pictures ? readPictures(a.pictures) : undefined;

  ctx.at.step = 'app';
  // The docs don't say the filter matches exactly: only the bundle id itself counts.
  const app = (await api.all(route`/v1/apps?filter[bundleId]=${BUNDLE_ID}`)).data.find((x) => x.attributes?.bundleId === BUNDLE_ID);
  if (!app) stop(`no app ${BUNDLE_ID}`);

  const territories = await countriesStep(ctx, app.id, countries);
  const buildId = await buildStep(ctx, app.id, a.version, a.build);
  const { record, live, submission } = await inFlightStep(ctx, app.id, a.version);
  await liveSignIn(ctx, live);

  // A dry run saves too: it only reads the store, and so fetching the live pictures is proven before
  // the run that writes.
  await saveStep(ctx, record ?? live, home, a.version, now);
  const releaseType = a.releaseWhenApproved ? 'AFTER_APPROVAL' : 'MANUAL';
  const recordId = await recordStep(ctx, app.id, a.version, record, releaseType);
  if (recordId) await demoSignInStep(ctx, recordId, a.version);
  else log('5 record: its demo sign-in is read once it is made');
  // A dry run with no record yet reads the live version: a new record starts as its copy.
  const readId = recordId ?? live?.id;
  await releaseStep(ctx, readId, releaseType);
  await buildOnRecordStep(ctx, readId, buildId, a.build);
  await textsStep(ctx, readId, !recordId, a.texts ? texts : undefined);
  const { summary: pictureCount, order } = await picturesStep(ctx, readId, pictures);
  await notesStep(ctx, readId, notes);

  ctx.at.step = 'last line';
  // Apple asks What's New of every version after the first, and a new record starts without it.
  if (live && texts.whatsNew === undefined && !(recordId && (await localization(ctx, recordId))?.attributes.whatsNew)) {
    problem(ctx, "What's New is empty; Apple asks it of every version after the first: give whats-new.txt, then run again");
  }
  if (ctx.problems.length) stop(`the run would stop at ${ctx.problems.join(', ')}; see above`);
  if (recordId && !ctx.dry) await readAgain(ctx, recordId, { releaseType, buildId, texts, order, notes });
  log(`${ctx.dry ? 'would be ready' : 'ready'}: ${a.version}, build ${a.build}, release ${releaseType}, countries ${territories.on} of ${territories.total} on, ${pictureCount}`);
  if (!a.submit) {
    log('not submitted: --submit sends it for review');
    return;
  }
  await submitStep(ctx, app.id, readId, a.version, submission);
}

// Everything the run wrote, read again before its last line: the store can show a change late (a new
// record's copies of the live version's sets, say), and "ready" is said of what the store holds.
async function readAgain(ctx: Ctx, versionId: string, want: {
  releaseType: string;
  buildId: string;
  texts: Partial<Record<TextKey, string>>;
  order?: Map<string, string[]>;
  notes?: string;
}): Promise<void> {
  const differ: string[] = [];
  const v = (await ctx.api.get(route`/v1/appStoreVersions/${versionId}`)).data;
  if (v.attributes.releaseType !== want.releaseType) differ.push(`the release choice is ${plain(v.attributes.releaseType)}`);
  if ((await ctx.api.one(route`/v1/appStoreVersions/${versionId}/build`))?.id !== want.buildId) differ.push('another build is on it');
  const all = await localizations(ctx, versionId);
  const others = all.map((l) => l.attributes.locale).filter((l) => l !== LOCALE);
  if (others.length) differ.push(`it has texts in ${plain(others.join(', '))}`);
  const loc = all.find((l) => l.attributes.locale === LOCALE);
  for (const [k, text] of Object.entries(want.texts)) if (loc?.attributes[k] !== text) differ.push(`${k} is not as given`);
  if (want.order) {
    const sets = loc ? await setsOf(ctx, loc.id) : [];
    for (const set of sets) {
      const type: string = set.attributes.screenshotDisplayType;
      const ids = want.order.get(type);
      if (!ids) {
        differ.push(`it has an ${type} set the folder doesn't`);
        continue;
      }
      const shots = await picturesIn(ctx, set.id);
      if (shots.map((x) => x.id).join() !== ids.join() || !shots.every(finished)) differ.push(`${type} is not the folder's pictures, finished, in its order`);
    }
    for (const type of want.order.keys()) if (!sets.some((x) => x.attributes.screenshotDisplayType === type)) differ.push(`it has no ${type} set`);
  }
  if (want.notes !== undefined && (await reviewDetail(ctx, versionId))?.attributes?.notes !== want.notes) differ.push('the notes are not as given');
  if (differ.length) stop(`read again, the record differs from what was written: ${differ.join('; ')}; run again`);
  ctx.log('last line: read again, as written');
}

async function countriesStep(ctx: Ctx, appId: string, file: Map<string, boolean>): Promise<{ on: number; total: number }> {
  ctx.at.step = '1 countries';
  const availability = await ctx.api.one(route`/v1/apps/${appId}/appAvailabilityV2`);
  if (!availability) stop('the app has no availability on the store; set its countries on the website once, then run again');
  ctx.log(`1 countries: later countries stay on: ${availability.attributes.availableInNewTerritories ? 'yes' : 'no'}`);
  const rows = await ctx.api.all(route`/v2/appAvailabilities/${availability.id}/territoryAvailabilities?include=territory&limit=50`);
  const store = new Map<string, boolean>(rows.data.map((r) => [r.relationships.territory.data.id, r.attributes.available === true]));
  const onOff = (on: boolean | undefined) => (on ? 'on' : 'off');
  const differ: string[] = [];
  for (const [territory, on] of file) {
    if (!store.has(territory)) differ.push(`${territory} is not in the store`);
    else if (store.get(territory) !== on) differ.push(`${territory} is ${onOff(store.get(territory))} in the store, ${onOff(on)} in the file`);
  }
  for (const territory of store.keys()) if (!file.has(territory)) differ.push(`${plain(territory)} is not in the file`);
  if (differ.length) stop(`${differ.length} differ from the file: ${differ.slice(0, 10).join('; ')}${differ.length > 10 ? '; and more' : ''}`);
  const on = [...file.values()].filter(Boolean).length;
  ctx.log(`1 countries: as the file says, ${on} of ${file.size} on`);
  return { on, total: file.size };
}

// Exactly the build asked for, never "the newest": another number or version is a refusal.
async function buildStep(ctx: Ctx, appId: string, version: string, number: string): Promise<string> {
  ctx.at.step = '2 build';
  const res = await ctx.api.all(route`/v1/builds?filter[app]=${appId}&filter[version]=${number}&include=preReleaseVersion&limit=200`);
  const versionOf = (b: Resource): string | undefined => {
    const id = b.relationships?.preReleaseVersion?.data?.id;
    return res.included.find((i) => i.type === 'preReleaseVersions' && i.id === id)?.attributes?.version;
  };
  // The docs don't say the filter matches exactly: only that number counts.
  const numbered = res.data.filter((b) => b.attributes?.version === number);
  const mine = numbered.filter((b) => versionOf(b) === version);
  if (!mine.length) stop(numbered.length ? `build ${number} is ${plain(numbered.map(versionOf).join(', '))}'s, not ${version}'s` : `no build ${number} of ${version}`);
  if (mine.length > 1) stop(`${mine.length} builds ${number} of ${version}; which one goes is not for this script to pick`);
  const b = mine[0].attributes;
  if (b.processingState !== 'VALID') stop(`build ${number} is ${plain(b.processingState)}, not VALID`);
  // Either is VALID and still can't go to review.
  if (b.expired === true) stop(`build ${number} has expired`);
  if (b.buildAudienceType === 'INTERNAL_ONLY') stop(`build ${number} is for internal testing only`);
  // Without the export answer the version waits for it after submission (WAITING_FOR_EXPORT_COMPLIANCE).
  const exportAnswer = b.usesNonExemptEncryption == null ? 'none on the build' : b.usesNonExemptEncryption ? 'non-exempt encryption' : 'no non-exempt encryption';
  ctx.log(`2 build: ${number} of ${version}, VALID; export answer: ${exportAnswer}`);
  return mine[0].id;
}

async function inFlightStep(ctx: Ctx, appId: string, version: string): Promise<{ record?: Resource; live?: Resource; submission?: Resource }> {
  ctx.at.step = '3 in flight';
  const versions = await versionsOf(ctx, appId);
  const named = versions.find((v) => v.attributes.versionString === version);
  const record = named ?? versions.find((v) => EDITABLE.has(stateOf(v)));
  const live = versions.find((v) => stateOf(v) === ON_SALE);
  // An open submission may hold only this run's record (an earlier run made it). One that holds
  // anything else is someone else's, and is left as it is.
  let submission: Resource | undefined;
  let holdsRecord = false;
  for (const s of await openSubmissions(ctx, appId)) {
    const items = await itemsOf(ctx, s.id);
    const other = items.find((i) => !record || i.relationships?.appStoreVersion?.data?.id !== record.id);
    if (other) {
      const held = versions.find((v) => v.id === other.relationships?.appStoreVersion?.data?.id);
      stop(`an open review submission (${plain(s.attributes.state)}) holds ${held ? plain(held.attributes.versionString) : 'something else'}; it is left as it is`);
    }
    submission = s;
    holdsRecord = items.length > 0;
  }
  // The record an earlier run put in its draft reads READY_FOR_REVIEW until it is submitted: that
  // run goes on from there, so a refused submission can be run again. Only that draft, holding it,
  // lets it go on: READY_FOR_REVIEW beside an empty draft waits somewhere else.
  const drafted = (v: Resource) => v === named && stateOf(v) === 'READY_FOR_REVIEW' && submission?.attributes.state === 'READY_FOR_REVIEW' && holdsRecord;
  const busy = versions.find((v) => IN_FLIGHT.has(stateOf(v)) && !drafted(v));
  if (busy) stop(`${plain(busy.attributes.versionString)} is ${stateOf(busy)}; nothing here cancels or releases it`);
  if (named && !EDITABLE.has(stateOf(named)) && !drafted(named)) stop(`${version} is ${plain(stateOf(named))}; a version is filled in only while it is being prepared`);
  ctx.log(`3 in flight: ${named && drafted(named) ? `only ${version}, in its draft submission` : 'nothing'}`);
  return { record, live, submission };
}

// Information only, before any record exists: whether the store answers the live version's demo
// sign-in readably, which a new record may start from. Only set or not is ever said.
async function liveSignIn(ctx: Ctx, live: Resource | undefined): Promise<void> {
  ctx.at.step = 'live sign-in';
  const head = "live version's demo sign-in:";
  if (!live) return ctx.log(`${head} no version on sale`);
  const d = await reviewDetail(ctx, live.id);
  if (!d) return ctx.log(`${head} no review details`);
  const set = (value: unknown) => (value ? 'yes' : 'no');
  ctx.log(`${head} name set ${set(d.attributes?.demoAccountName)}, password set ${set(d.attributes?.demoAccountPassword)}`);
}

function utcStamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

// What this run may overwrite is saved first, to put back by hand: which record and build, the texts,
// the release choice and the pictures with their order (as the store renders them). The notes are
// not: they can hold sign-in details. Unfinished pictures were never shown, and have no file to save.
async function saveStep(ctx: Ctx, from: Resource | undefined, home: string, version: string, now: () => number): Promise<void> {
  ctx.at.step = '4 save';
  // Only its owner reads what is saved: the texts may not be public yet.
  const dir = path.join(home, '.appstoreconnect', 'saved', `${version}-${utcStamp(now())}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const loc = await localization(ctx, from?.id);
  const pictures: Record<string, string[]> = {};
  // Each picture is a download of up to MAX_PICTURE_BYTES: how many there are is held to what Apple
  // takes before the first is fetched.
  const sets = loc ? await setsOf(ctx, loc.id) : [];
  if (sets.length > DISPLAY_TYPES) stop(`the store shows ${sets.length} picture sets; Apple has ${DISPLAY_TYPES} display types`);
  const listed: [string, Resource[]][] = [];
  for (const set of sets) {
    const type: string = set.attributes.screenshotDisplayType;
    const shots = await picturesIn(ctx, set.id);
    if (shots.length > MAX_PICTURES) stop(`the store shows ${shots.length} pictures in ${type}; a set takes at most ${MAX_PICTURES}`);
    listed.push([type, shots]);
  }
  for (const [type, shots] of listed) {
    const saved: string[] = [];
    for (const shot of shots) {
      const asset = shot.attributes.imageAsset;
      if (!asset) continue;
      const name = `${type}/${String(saved.length + 1).padStart(2, '0')}-${path.basename(shot.attributes.fileName)}`;
      const url = String(asset.templateUrl).replace('{w}', asset.width).replace('{h}', asset.height).replace('{f}', 'png');
      const bytes = await fileServer(`fetching ${plain(name)}`, url);
      mkdirSync(path.join(dir, type), { recursive: true, mode: 0o700 });
      writeFileSync(path.join(dir, name), bytes, { mode: 0o600 });
      saved.push(name);
    }
    pictures[type] = saved;
  }
  const texts = loc ? Object.fromEntries(Object.keys(TEXT_FILES).map((k) => [k, loc.attributes[k] ?? null])) : null;
  const build = from ? await ctx.api.one(route`/v1/appStoreVersions/${from.id}/build`) : null;
  const state = {
    id: from?.id ?? null,
    version: from?.attributes.versionString ?? null,
    locale: loc ? LOCALE : null,
    build: build?.attributes?.version ?? null,
    appVersionState: from ? stateOf(from) : null,
    releaseType: from?.attributes.releaseType ?? null,
    texts,
    pictures,
    notes: 'not saved: the notes can hold sign-in details',
  };
  writeFileSync(path.join(dir, 'state.json'), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  ctx.log(`4 saved${ctx.dry ? ', a copy on this computer only; the store is unchanged' : ''}: ${dir}`);
  ctx.log('4 saved: not the notes: copy them on the website first to keep them');
}

// The record named --version if it is being prepared, else the one being prepared renamed to it,
// else a new one.
async function recordStep(ctx: Ctx, appId: string, version: string, record: Resource | undefined, releaseType: string): Promise<string | undefined> {
  ctx.at.step = '5 record';
  const lookFor = async () => (await versionsOf(ctx, appId)).find((v) => v.attributes.versionString === version)?.id;
  if (record?.attributes.versionString === version) {
    ctx.log(`5 record: ${version}, ${stateOf(record)}`);
    return record.id;
  }
  if (record) {
    const was = plain(record.attributes.versionString);
    if (ctx.dry) {
      ctx.log(`5 record: would rename ${was} to ${version}`);
      return record.id;
    }
    const id = await change(ctx, `the record renamed ${version}`, () => ctx.api.write('PATCH', route`/v1/appStoreVersions/${record.id}`, {
      data: { type: 'appStoreVersions', id: record.id, attributes: { versionString: version } },
    }), lookFor);
    ctx.log(`5 record: ${was} renamed ${version}`);
    return id;
  }
  if (ctx.dry) {
    ctx.log(`5 record: would make ${version}`);
    return undefined;
  }
  const id = await change(ctx, `a new record ${version}`, () => ctx.api.write('POST', route`/v1/appStoreVersions`, {
    data: {
      type: 'appStoreVersions', attributes: { platform: 'IOS', versionString: version, releaseType },
      relationships: { app: { data: { type: 'apps', id: appId } } },
    },
  }), lookFor);
  ctx.log(`5 record: made ${version}`);
  return id;
}

// The demo sign-in is only read, on the record: this script never writes or prints it. A record
// without it (a new one may not bring it along) can't go to review, so the run stops before anything
// more is written to it; a dry run reads on, to show the steps after it.
async function demoSignInStep(ctx: Ctx, versionId: string, version: string): Promise<void> {
  const d = await reviewDetail(ctx, versionId);
  const name = Boolean(d?.attributes?.demoAccountName);
  const password = Boolean(d?.attributes?.demoAccountPassword);
  const said = `name: ${name ? 'set' : 'not set'}, password: ${password ? 'set' : 'not set'}`;
  if (!name || !password) return problem(ctx, `the demo sign-in on ${version} is not complete (${said}); set it in App Review Information, then run again`);
  ctx.log(`5 record: demo sign-in ${said}`);
}

async function releaseStep(ctx: Ctx, versionId: string | undefined, wanted: string): Promise<void> {
  ctx.at.step = '6 release';
  const read = async () => (versionId ? (await ctx.api.get(route`/v1/appStoreVersions/${versionId}`)).data.attributes.releaseType : undefined);
  const stands = await read();
  if (stands === wanted) return ctx.log(`6 release: ${wanted}`);
  if (ctx.dry) return ctx.log(`6 release: would be ${wanted} (stands: ${plain(stands ?? 'none')})`);
  await change(ctx, `the release choice ${wanted}`, () => ctx.api.write('PATCH', route`/v1/appStoreVersions/${versionId}`, {
    data: { type: 'appStoreVersions', id: versionId, attributes: { releaseType: wanted } },
  }), async () => yes((await read()) === wanted));
  ctx.log(`6 release: ${wanted}, read back`);
}

async function buildOnRecordStep(ctx: Ctx, versionId: string | undefined, buildId: string, number: string): Promise<void> {
  ctx.at.step = '7 build on the record';
  const read = async () => (versionId ? (await ctx.api.one(route`/v1/appStoreVersions/${versionId}/build`))?.id : undefined);
  if ((await read()) === buildId) return ctx.log(`7 build on the record: ${number}`);
  if (ctx.dry) return ctx.log(`7 build on the record: would be ${number}`);
  await change(ctx, `build ${number} on the record`, () => ctx.api.write('PATCH', route`/v1/appStoreVersions/${versionId}/relationships/build`, {
    data: { type: 'builds', id: buildId },
  }), async () => yes((await read()) === buildId));
  ctx.log(`7 build on the record: ${number}, read back`);
}

// fromLive: a dry run with no record reads the version on sale, and a new record may not start with
// its texts, so none of them is said to be as given.
async function textsStep(ctx: Ctx, versionId: string | undefined, fromLive: boolean, texts: Partial<Record<TextKey, string>> | undefined): Promise<void> {
  ctx.at.step = '8 texts';
  // Texts in another language would go to review as they stand, What's New empty: only en-US is filled.
  const all = await localizations(ctx, versionId);
  const locales: string[] = all.map((l) => l.attributes.locale);
  if (locales.length) ctx.log(`8 texts: languages: ${plain(locales.join(', '))}`);
  const others = locales.filter((l) => l !== LOCALE);
  if (locales.includes(LOCALE) && others.length) {
    problem(ctx, `the record also has texts in ${plain(others.join(', '))}, which this script doesn't fill: remove them on the website, then run again`);
  }
  if (!texts) return ctx.log('8 texts: none given');
  const keys = Object.keys(texts) as TextKey[];
  for (const k of Object.keys(TEXT_FILES) as TextKey[]) if (!keys.includes(k)) ctx.log(`8 texts: ${k}: no file, stays`);
  if (!keys.length) return;
  const loc = all.find((l) => l.attributes.locale === LOCALE);
  if (!loc) stop(`the record has no ${LOCALE} texts`);
  const stands = (k: TextKey): string => loc.attributes[k] ?? '';
  const differ = keys.filter((k) => fromLive || stands(k) !== texts[k]);
  for (const k of keys) {
    const head = `8 texts: ${k}, ${measure(k, texts[k] as string)}`;
    if (!differ.includes(k)) ctx.log(`${head}: as given`);
    else ctx.log(`${head}\n    ${fromLive ? 'on sale: ' : 'stands:  '} ${plain(JSON.stringify(stands(k)))}\n    ${ctx.dry ? 'would be' : 'becomes'}: ${JSON.stringify(texts[k])}`);
  }
  if (!differ.length || ctx.dry) return;
  const id = loc.id;
  // A store that keeps a text otherwise than sent never shows it: giving up says what it holds.
  let held: Resource | undefined;
  try {
    await change(ctx, `the texts ${differ.join(', ')}`, () => ctx.api.write('PATCH', route`/v1/appStoreVersionLocalizations/${id}`, {
      data: { type: 'appStoreVersionLocalizations', id, attributes: Object.fromEntries(differ.map((k) => [k, texts[k]])) },
    }), async () => {
      held = await localization(ctx, versionId);
      return yes(differ.every((k) => held?.attributes?.[k] === texts[k]));
    });
  } catch (e) {
    if (!(e instanceof Stop) || !held) throw e;
    const shown = differ.filter((k) => held?.attributes?.[k] !== texts[k]);
    stop(`${e.message}${shown.map((k) => `\n  ${k}\n    holds: ${plain(JSON.stringify(held?.attributes?.[k] ?? null))}\n    sent:  ${JSON.stringify(texts[k])}`).join('')}`);
  }
  ctx.log(`8 texts: ${differ.join(', ')} written, read back`);
}

// unfinished: pictures a stopped run reserved and never finished, removed before any upload.
type SetPlan = { type: string; files: Picture[]; setId?: string; ids: (string | undefined)[]; unfinished: Resource[]; old: Resource[] };

const finished = (shot: Resource): boolean => shot.attributes.assetDeliveryState?.state === 'COMPLETE';

// The folder takes the place of every set on the version. In a set that stays, the new pictures go
// in and read COMPLETE before the old ones go, and the sets the folder doesn't hold go only after
// every new picture is COMPLETE: a set is never empty, and an upload that fails leaves the old ones.
// Returns the last line's count and, after a run that writes, each set's pictures in order.
async function picturesStep(ctx: Ctx, versionId: string | undefined, wanted: Map<string, Picture[]> | undefined): Promise<{ summary: string; order?: Map<string, string[]> }> {
  ctx.at.step = '9 pictures';
  const loc = await localization(ctx, versionId);
  // The sets hang off the en-US texts.
  if (wanted && !loc) stop(`the record has no ${LOCALE} texts`);
  const standing: { type: string; id: string; shots: Resource[] }[] = [];
  for (const set of loc ? await setsOf(ctx, loc.id) : []) {
    standing.push({ type: set.attributes.screenshotDisplayType, id: set.id, shots: await picturesIn(ctx, set.id) });
  }
  if (!wanted) {
    const n = standing.reduce((sum, s) => sum + s.shots.length, 0);
    ctx.log(`9 pictures: none given; ${n} stand`);
    return { summary: `pictures ${n}` };
  }
  // A picture already there (the same file, finished) stays where it is wanted; any other goes.
  const plans: SetPlan[] = [...wanted].map(([type, files]) => {
    const here = standing.find((s) => s.type === type)?.shots ?? [];
    const free = here.filter(finished);
    const ids = files.map((f) => {
      const i = free.findIndex((s) => s.attributes.sourceFileChecksum === f.md5);
      return i < 0 ? undefined : free.splice(i, 1)[0].id;
    });
    // Unfinished ones go first only beside a finished one: the set is never empty.
    const unfinished = here.some(finished) ? here.filter((s) => !finished(s)) : [];
    const old = here.filter((s) => !ids.includes(s.id) && !unfinished.includes(s));
    return { type, files, setId: standing.find((s) => s.type === type)?.id, ids, unfinished, old };
  });
  // The old pictures go only once the new are in, so a set holds both for a while: more than Apple
  // takes is refused here, before any upload, not halfway through.
  for (const p of plans) {
    const stand = (standing.find((s) => s.type === p.type)?.shots.length ?? 0) - p.unfinished.length;
    const peak = stand + p.ids.filter((id) => !id).length;
    if (peak > MAX_PICTURES) stop(`${p.type} would hold ${peak} pictures at once (${stand} stand, ${peak - stand} new); it takes at most ${MAX_PICTURES}: remove old ones on the website, then run again`);
  }
  const dropped = standing.filter((s) => !wanted.has(s.type));
  const would = ctx.dry ? 'would ' : '';
  for (const p of plans) {
    const first = p.unfinished.length ? `, ${would}remove ${p.unfinished.length} unfinished first` : '';
    ctx.log(`9 pictures: ${p.type}: ${p.files.length} in the folder; ${would}upload ${p.ids.filter((id) => !id).length}${first}, ${would}remove ${p.old.length}`);
    ctx.log(`9 pictures: ${p.type} in this order: ${p.files.map((f) => f.name).join(', ')}`);
  }
  for (const d of dropped) ctx.log(`9 pictures: ${d.type}: not in the folder; the set ${ctx.dry ? 'would go' : 'goes'} with its ${d.shots.length}`);
  const total = plans.reduce((sum, p) => sum + p.files.length, 0);
  const summary = `pictures ${total} (${plans.map((p) => `${p.type} ${p.files.length}`).join(', ')})`;
  if (ctx.dry) return { summary };
  const locId = (loc as Resource).id;

  for (const p of plans) {
    for (const shot of p.unfinished) await removePicture(ctx, p.type, p.setId as string, shot);
    if (p.ids.every(Boolean)) continue;
    p.setId ??= await change(ctx, `the ${p.type} set`, () => ctx.api.write('POST', route`/v1/appScreenshotSets`, {
      data: {
        type: 'appScreenshotSets', attributes: { screenshotDisplayType: p.type },
        relationships: { appStoreVersionLocalization: { data: { type: 'appStoreVersionLocalizations', id: locId } } },
      },
    }), async () => (await setsOf(ctx, locId)).find((s) => s.attributes.screenshotDisplayType === p.type)?.id);
    for (const [i, file] of p.files.entries()) {
      if (!p.ids[i]) p.ids[i] = await upload(ctx, p.setId, p.type, file);
    }
  }
  for (const p of plans) {
    const setId = p.setId as string;
    for (const shot of p.old) await removePicture(ctx, p.type, setId, shot);
    const order = p.ids.join();
    if ((await picturesIn(ctx, setId)).map((s) => s.id).join() !== order) {
      await change(ctx, `${p.type} in the folder's order`, () => ctx.api.write('PATCH', route`/v1/appScreenshotSets/${setId}/relationships/appScreenshots`, {
        data: p.ids.map((id) => ({ type: 'appScreenshots', id })),
      }), async () => yes((await picturesIn(ctx, setId)).map((s) => s.id).join() === order));
    }
    ctx.log(`9 pictures: ${p.type}: ${p.files.length} in the folder's order, read back`);
  }
  for (const d of dropped) {
    await change(ctx, `the ${d.type} set removed`, () => ctx.api.write('DELETE', route`/v1/appScreenshotSets/${d.id}`),
      async () => yes(!(await setsOf(ctx, locId)).some((s) => s.id === d.id)));
    ctx.log(`9 pictures: ${d.type}: removed`);
  }
  return { summary, order: new Map(plans.map((p) => [p.type, p.ids as string[]])) };
}

async function removePicture(ctx: Ctx, type: string, setId: string, shot: Resource): Promise<void> {
  await change(ctx, `${type}/${plain(shot.attributes.fileName)} removed`, () => ctx.api.write('DELETE', route`/v1/appScreenshots/${shot.id}`),
    async () => yes(!(await picturesIn(ctx, setId)).some((s) => s.id === shot.id)));
}

// The store's file server gives and takes the pictures' bytes: it gets the headers it asked for, never
// the token.
async function fileServer(what: string, url: string, init: RequestInit = {}): Promise<Buffer> {
  // Plain http would show a picture's bytes, and the headers the store asked for, to the network.
  if (!String(url).startsWith('https://')) stop(`${what}: the store gave an address that is not https; not fetched`);
  let res: Response;
  let body: Buffer;
  try {
    // A redirect would carry a picture's bytes and the headers the store asked for to any address:
    // its 3xx is a refusal, not followed.
    res = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    body = await readBounded(res, MAX_PICTURE_BYTES, what);
  } catch (e) {
    if (e instanceof Stop) throw e;
    return stop(`no answer ${what}`);
  }
  if (!res.ok) stop(`${what}: status ${res.status}`);
  return body;
}

async function upload(ctx: Ctx, setId: string, type: string, file: Picture): Promise<string> {
  const name = `${type}/${file.name}`;
  let made: Resource | undefined;
  try {
    made = (await ctx.api.write('POST', route`/v1/appScreenshots`, {
      data: {
        type: 'appScreenshots', attributes: { fileName: file.name, fileSize: file.bytes.length },
        relationships: { appScreenshotSet: { data: { type: 'appScreenshotSets', id: setId } } },
      },
    }))?.data;
  } catch (e) {
    if (!(e instanceof Lost)) throw e;
  }
  // Where to upload comes only in the answer, lost, unreadable or empty here. A picture reserved and
  // never finished is not COMPLETE, so the next run takes it for an old one and removes it.
  if (!made) stop(`no answer while reserving ${name}; run again`);
  // Stopping here leaves the picture reserved and unfinished, which the next run removes.
  const ops = made.attributes.uploadOperations ?? [];
  if (ops.length > MAX_UPLOAD_PARTS) stop(`the store asked for ${Number(ops.length)} upload parts for ${name}; it takes at most ${MAX_UPLOAD_PARTS}`);
  for (const op of ops) {
    const headers = Object.fromEntries((op.requestHeaders ?? []).map((h: { name: string; value: string }) => [h.name, h.value]));
    await fileServer(`uploading ${name}`, op.url, { method: op.method, headers, body: file.bytes.subarray(op.offset, op.offset + op.length) });
  }
  await change(ctx, `${name} COMPLETE`, () => ctx.api.write('PATCH', route`/v1/appScreenshots/${made.id}`, {
    data: { type: 'appScreenshots', id: made.id, attributes: { uploaded: true, sourceFileChecksum: file.md5 } },
  }), async () => {
    const a = (await ctx.api.get(route`/v1/appScreenshots/${made.id}`)).data.attributes;
    const state = a.assetDeliveryState?.state;
    if (state === 'FAILED') {
      const codes = (a.assetDeliveryState.errors ?? []).map((e: { code?: string }) => e.code).join(', ');
      stop(`${name} ended FAILED${codes ? ` (${plain(codes)})` : ''}; the old pictures stay`);
    }
    if (state !== 'COMPLETE') return undefined;
    // Read back at its size: the store's image is the file's.
    if (a.imageAsset?.width !== file.width || a.imageAsset?.height !== file.height) {
      stop(`${name} reads back at ${plain(a.imageAsset?.width)} x ${plain(a.imageAsset?.height)}, not ${file.width} x ${file.height}`);
    }
    return true;
  });
  ctx.log(`9 pictures: ${name} COMPLETE at ${file.width} x ${file.height}`);
  return made.id;
}

// notes.txt goes whole, as it is, and is read back; only its length is ever printed.
async function notesStep(ctx: Ctx, versionId: string | undefined, notes: string | undefined): Promise<void> {
  ctx.at.step = '10 review details';
  if (notes === undefined) return ctx.log('10 review details: no notes.txt; the notes stay as they stand');
  const line = `10 review details: notes: ${measure('notes', notes)}`;
  const stands = await reviewDetail(ctx, versionId);
  if (stands?.attributes?.notes === notes) return ctx.log(`${line}, as given`);
  if (ctx.dry) return ctx.log(`${line}, would be written`);
  // The demo sign-in step found these review details on the record.
  const id = (stands as Resource).id;
  await change(ctx, 'the notes', () => ctx.api.write('PATCH', route`/v1/appStoreReviewDetails/${id}`, {
    data: { type: 'appStoreReviewDetails', id, attributes: { notes } },
  }), async () => yes((await reviewDetail(ctx, versionId))?.attributes?.notes === notes));
  ctx.log(`${line}, written, read back`);
}

async function submitStep(ctx: Ctx, appId: string, versionId: string | undefined, version: string, submission: Resource | undefined): Promise<void> {
  ctx.at.step = '11 submission';
  if (ctx.dry) return ctx.log('11 submission: would submit for review');
  // Step 3 left no open submission but this run's, so one that shows up after a lost answer is ours.
  const submissionId = submission?.id ?? await change(ctx, 'a review submission', () => ctx.api.write('POST', route`/v1/reviewSubmissions`, {
    data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: { data: { type: 'apps', id: appId } } } },
  }), async () => (await openSubmissions(ctx, appId)).find((s) => s.attributes.state === 'READY_FOR_REVIEW')?.id);
  const holds = async () => yes((await itemsOf(ctx, submissionId)).some((i) => i.relationships?.appStoreVersion?.data?.id === versionId));
  if (!(await holds())) {
    await change(ctx, `${version} in the submission`, () => ctx.api.write('POST', route`/v1/reviewSubmissionItems`, {
      data: {
        type: 'reviewSubmissionItems',
        relationships: {
          reviewSubmission: { data: { type: 'reviewSubmissions', id: submissionId } },
          appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
        },
      },
    }), holds);
  }
  // Step 3 read the draft minutes ago, before the uploads: whatever is in it now goes with the submit.
  if ((await itemsOf(ctx, submissionId)).some((i) => i.relationships?.appStoreVersion?.data?.id !== versionId)) {
    stop(`the review submission now holds something besides ${version}; nothing was submitted`);
  }
  // Once the store took it, or its answer was lost, the version may be with Apple whatever ends this
  // run: a stop says so; a refusal of it does not. Any state past the draft (WAITING_FOR_REVIEW, or
  // already IN_REVIEW, WAITING_FOR_EXPORT_COMPLIANCE...) is submitted.
  let sent = false;
  let state: string;
  try {
    state = await change(ctx, `${version} submitted`, async () => {
      try {
        await ctx.api.write('PATCH', route`/v1/reviewSubmissions/${submissionId}`, {
          data: { type: 'reviewSubmissions', id: submissionId, attributes: { submitted: true } },
        });
      } catch (e) {
        sent = e instanceof Lost;
        throw e;
      }
      sent = true;
    }, async () => {
      const now = stateOf((await ctx.api.get(route`/v1/appStoreVersions/${versionId}`)).data);
      return IN_FLIGHT.has(now) && now !== 'READY_FOR_REVIEW' ? now : undefined;
    });
  } catch (e) {
    if (!(e instanceof Stop) || !sent) throw e;
    stop(`${e.message}; it may have been submitted: look at the version on the website before running again`);
  }
  ctx.log(`11 submission: ${version} is ${state}`);
}

if (import.meta.main) {
  process.exitCode = await run(process.argv.slice(2), {
    baseUrl: STORE, home: homedir(), env: process.env, log: (line) => console.log(line), now: Date.now,
  });
}
