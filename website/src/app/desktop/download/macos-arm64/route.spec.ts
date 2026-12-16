import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const ASSET = "https://cdn.autonomous.ai/harness/desktop/1.3.4/Tim-macos-arm64.dmg";

function manifest(body: unknown): void {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(body), { status: 200 })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GET /desktop/download/macos-arm64", () => {
  it("redirects to the Apple silicon dmg the manifest currently advertises", async () => {
    manifest({
      "tim-macos-dmg": { url: "https://cdn.autonomous.ai/harness/desktop/1.3.4/Tim-macos.dmg" },
      "tim-macos-arm64-dmg": { version: "1.3.4", url: ASSET, sha256: "x", size: 1 },
    });

    const res = await GET();

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(ASSET);
    expect(res.headers.get("Cache-Control")).toBe("no-store, max-age=0");
  });

  // The old desktop-* keys stay frozen at the bridge release, the last Harness-shaped one: a new visitor gets Tim.
  it("never serves the frozen desktop-macos-arm64-dmg key", async () => {
    manifest({ "desktop-macos-arm64-dmg": { url: "https://cdn.autonomous.ai/harness/desktop/1.3.4/Harness-macos-arm64.dmg" } });

    const res = await GET();

    expect(res.status).toBe(503);
    expect(await res.text()).toBe("Desktop download is temporarily unavailable (no usable tim-macos-arm64-dmg entry).\n");
  });
});
