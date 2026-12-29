import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { releaseAssetBase } from './harness-web-assets.mjs';

const base = new URL(process.argv[2] || 'http://127.0.0.1:3000');
const release = JSON.parse(await readFile(new URL('../harness-web-release.json', import.meta.url), 'utf8'));
const assetBase = releaseAssetBase(release);
// The home page and the device guide go to autonomous.ai's Meet Harness page, temporarily, query and all;
// the old address `/web` follows the home page.
const old = await fetch(new URL('/web?machine=fixture-machine&agent=fixture-agent', base), { redirect: 'manual' });
assert.equal(old.status, 307, '/web must redirect to /');
assert.equal(new URL(old.headers.get('location'), base).href, new URL('/?machine=fixture-machine&agent=fixture-agent', base).href);
const meetHarness = 'https://www.autonomous.ai/meet-harness';
for (const [route, destination] of [
  ['/', meetHarness],
  ['/?machine=fixture-machine&agent=fixture-agent', `${meetHarness}?machine=fixture-machine&agent=fixture-agent`],
  ['/device', meetHarness],
  ['/device?utm_source=qr', `${meetHarness}?utm_source=qr`],
]) {
  const response = await fetch(new URL(route, base), { redirect: 'manual' });
  assert.equal(response.status, 307, `${route} must redirect to the Meet Harness page`);
  assert.equal(response.headers.get('location'), destination, route);
}
// Only the guide page moved; its download links stay here. Where they lead depends on the release manifest
// being reachable, so the check is only that they do not follow the guide page.
const deviceDownload = await fetch(new URL('/device/download-macos', base), { redirect: 'manual' });
assert.notEqual(deviceDownload.status, 307, '/device/download-macos must not follow the guide page');
assert.ok(!(deviceDownload.headers.get('location') ?? '').includes('meet-harness'), '/device/download-macos must not go to Meet Harness');
// `hn view` links (/?viewer=1, tui/src/viewer.rs) get a page of their own, and stay on this site.
const viewerLink = '/?viewer=1&machine=fixture-machine&agent=fixture-agent';
const moved = await fetch(new URL(viewerLink, base), { redirect: 'manual' });
assert.equal(moved.status, 200, viewerLink);
assert.match(moved.headers.get('content-type'), /text\/html/);
assert.match(moved.headers.get('cache-control'), /no-store/);
assert.equal(moved.headers.get('referrer-policy'), 'no-referrer');
assert.equal(await moved.text(), await readFile(new URL('../public/moved/index.html', import.meta.url), 'utf8'));
// The web app's own page, and each release's copy of it, opens nothing. Next matches in any case.
for (const route of ['/harness-web', '/harness-web/', '/Harness-Web', '/harness-web/index.html', `${assetBase}index.html`, `${assetBase.toUpperCase().replace('/HARNESS-WEB/RELEASES/', '/harness-web/Releases/')}index.html`]) {
  let url = new URL(route, base), response = await fetch(url, { redirect: 'manual' });
  // A trailing slash goes first, permanently.
  if (response.status === 308) response = await fetch(url = new URL(response.headers.get('location'), url), { redirect: 'manual' });
  assert.equal(response.status, 307, route);
  assert.equal(new URL(response.headers.get('location'), base).href, new URL('/', base).href, route);
}
// Shared links and the sign-in they need serve the web app.
for (const route of ['/s/11111111-1111-4111-8111-111111111111', '/auth/callback?code=fixture-code&state=fixture-state', '/callback']) {
  const response = await fetch(new URL(route, base));
  assert.equal(response.status, 200, route);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  const html = await response.text();
  assert.match(html, /<base href="\/harness-web\/">/);
  assert.match(html, /_flutter\.loader\.load\(/);
  assert.ok(html.includes(`"entrypointBaseUrl":"${assetBase}"`), 'Entrypoint must bypass previous-release caches');
  assert.ok(html.includes(`"assetBase":"${assetBase}"`), 'Fonts and assets must belong to the same release');
  // The first-visit splash (#1674) carries the only loading text, and Flutter's first frame removes it.
  assert.match(html, /<div id="harness-splash" role="status">/, 'The first visit must show the splash');
  assert.match(html, /addEventListener\('flutter-first-frame'[\s\S]*?getElementById\('harness-splash'\)/, 'Flutter must remove the splash on its first frame');
  assert.equal(html.split('Opening Harness').length - 1, 1, 'The loading text must live only in the splash');
  assert.ok(!html.includes('fixture-code'), 'Callback codes must not be embedded in the page');
}
for (const [route, type] of [
  [`${assetBase}main.dart.js`, /javascript/],
  [`${assetBase}assets/FontManifest.json`, /json/],
  [`${assetBase}canvaskit/chromium/canvaskit.wasm`, /application\/wasm/],
]) {
  const response = await fetch(new URL(route, base), { method: 'HEAD' });
  assert.equal(response.status, 200, route);
  assert.match(response.headers.get('content-type'), type);
  assert.match(response.headers.get('cache-control'), /immutable/);
  assert.ok(!response.headers.get('cache-control').includes('no-store'), route);
  const etag = response.headers.get('etag');
  assert.ok(etag, `Missing asset ETag: ${route}`);
  // Explicit revalidation avoids Node fetch's default no-store behavior when
  // callers supply conditional headers; browsers validate their cached assets.
  const cached = await fetch(new URL(route, base), {
    cache: 'no-cache', headers: { 'If-None-Match': etag },
  });
  assert.equal(cached.status, 304, `Unchanged asset must reuse cached bytes: ${route}`);
  assert.equal((await cached.arrayBuffer()).byteLength, 0);
  const stale = await fetch(new URL(route, base), {
    method: 'HEAD', cache: 'no-cache', headers: { 'If-None-Match': '"previous-release"' },
  });
  assert.equal(stale.status, 200, `Changed asset must load the new release: ${route}`);
}
// The bytes as sent, which fetch would decode on its own.
const raw = (url, acceptEncoding) => new Promise((resolve, reject) => {
  request(url, { headers: { 'accept-encoding': acceptEncoding } }, (response) => {
    const chunks = [];
    response.on('data', (chunk) => chunks.push(chunk));
    response.on('end', () => resolve({ headers: response.headers, body: Buffer.concat(chunks) }));
  }).on('error', reject).end();
});
// Pre-compressed at build time (scripts/precompress.mjs): brotli to a browser that takes it, gzip
// to one that takes only gzip, the file as is to one that takes neither; one cache entry per encoding.
for (const route of [`${assetBase}main.dart.js`, `${assetBase}canvaskit/chromium/canvaskit.wasm`]) {
  const plain = await raw(new URL(route, base), 'identity');
  assert.equal(plain.headers['content-encoding'], undefined, route);
  for (const [acceptEncoding, encoding, decode] of [
    ['gzip, deflate, br, zstd', 'br', brotliDecompressSync],
    ['gzip, deflate', 'gzip', gunzipSync],
    // q=0 refuses an encoding: this browser takes gzip, not brotli.
    ['br;q=0, gzip', 'gzip', gunzipSync],
  ]) {
    const sent = await raw(new URL(route, base), acceptEncoding);
    assert.equal(sent.headers['content-encoding'], encoding, `${route} for ${acceptEncoding}`);
    assert.equal(sent.headers['content-type'], plain.headers['content-type'], route);
    assert.match(sent.headers.vary ?? '', /accept-encoding/i, route);
    assert.match(sent.headers['cache-control'], /immutable/, route);
    assert.ok(sent.body.length < plain.body.length, `${route} must be smaller as ${encoding}`);
    assert.ok(decode(sent.body).equals(plain.body), `${route} as ${encoding} must decode to the file`);
  }
}
const published = await (await fetch(new URL('/harness-web/release.json', base))).json();
assert.equal(published.version, release.version);
assert.equal(published.sourceCommit, release.sourceCommit);
for (const route of ['/download', '/pair']) {
  const response = await fetch(new URL(route, base), { redirect: 'manual' });
  assert.equal(response.status, 200, route);
  assert.match(await response.text(), /Harness/);
}
// The Harness Device guide replaced the desktop download page; /device sends it on.
const desktop = await fetch(new URL('/desktop', base), { redirect: 'manual' });
assert.equal(desktop.status, 308, '/desktop must redirect to /device');
assert.equal(new URL(desktop.headers.get('location'), base).href, new URL('/device', base).href);
for (const [route, destination] of [
  ['/install.sh', 'https://cdn.autonomous.ai/harness/cli/install.sh'],
  ['/cli/install.sh', 'https://cdn.autonomous.ai/harness/cli/install.sh'],
  ['/desktop/install.sh', 'https://cdn.autonomous.ai/harness/desktop/install.sh'],
]) {
  const response = await fetch(new URL(route, base), { redirect: 'manual' });
  assert.equal(response.status, 308);
  assert.equal(response.headers.get('location'), destination);
}
console.log(`Harness Web ${release.version}: viewer-link page, shared-agent links, callback, assets, download and phone setup pages, the home page and /device redirects to Meet Harness, the /desktop redirect and installer redirects passed.`);
