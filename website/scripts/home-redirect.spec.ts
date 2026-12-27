import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import nextConfig from "../next.config.js";

const siteRedirects = async () => (await nextConfig.redirects()).filter((r) => !("has" in r));
const beforeFiles = async () => (await nextConfig.rewrites()).beforeFiles;

const viewer = [{ type: "query", key: "viewer" }];
const meetHarness = "https://www.autonomous.ai/meet-harness";

it("sends the home page to autonomous.ai's Meet Harness page, temporarily", async () => {
  expect(await siteRedirects()).toContainEqual({ source: "/", missing: viewer, destination: meetHarness, permanent: false });
});

it("sends the /device page to autonomous.ai's Meet Harness page, temporarily", async () => {
  expect(await siteRedirects()).toContainEqual({ source: "/device", destination: meetHarness, permanent: false });
});

it("answers a viewer link with a page of its own, and hands its ids to no other site", async () => {
  // Installed `hn` builds print /?viewer=1&machine=…&agent=… (tui/src/viewer.rs).
  expect((await beforeFiles()).filter((r) => r.source === "/")).toEqual([
    { source: "/", has: viewer, destination: "/moved/index.html" },
  ]);
  const page = await readFile(path.join(import.meta.dirname, "../public/moved/index.html"), "utf8");
  expect(page).toContain("<h1>This page has moved.</h1>");
  expect(page).toContain("<p>Open it in the Harness app.</p>");
  expect(page).toContain('<a href="/download">Get the app</a>');
  expect(page).not.toContain("<script");
});

it("serves the web app to shared links and the sign-in they need, and nowhere else", async () => {
  const sources = (await beforeFiles()).filter((r) => r.destination === "/harness-web/index.html").map((r) => r.source);
  expect(sources.sort()).toEqual(["/auth/callback", "/callback", "/s/:id"]);
});

it("sends the web app's own page, and each release's copy of it, to the home page", async () => {
  const site = await siteRedirects();
  for (const source of ["/harness-web", "/harness-web/index.html", "/harness-web/releases/:path*/index.html"]) {
    expect(site).toContainEqual({ source, destination: "/", permanent: false });
  }
});

it("redirects none of the pages the home page and /device change must not reach", async () => {
  // Next matches a source exactly, so the '/' and '/device' sources catch only those two pages.
  const kept = ["/app", "/pair", "/signin", "/machine-checkout", "/hub", "/download", "/s/:id", "/auth/callback", "/callback"];
  const sources = (await siteRedirects()).map((r) => r.source);
  expect(sources.filter((s) => kept.includes(s) || s.startsWith("/desktop/download") || s.startsWith("/device/"))).toEqual([]);
});

it("keeps the /desktop and /web redirects", async () => {
  const site = await siteRedirects();
  expect(site).toContainEqual({ source: "/desktop", destination: "/device", permanent: true });
  expect(site).toContainEqual({ source: "/web", destination: "/", permanent: false });
});
