/**
 * `GET /desktop/download/linux-arm64` — hand a Linux ARM64 visitor the current signed `.AppImage`, the
 * `tim-linux-arm64` key (the old `desktop-linux-arm64` stays frozen at the bridge release).
 * See `lib/desktopManifest.ts` for the shared manifest-resolution/redirect logic.
 */

import { resolveDesktopDownload } from "@/lib/desktopManifest";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return resolveDesktopDownload("tim-linux-arm64", ".AppImage");
}
