/**
 * `GET /desktop/download/linux-x64` — hand a Linux x64 visitor the current signed `.AppImage`, the
 * `tim-linux-x64` key (the old `desktop-linux-x64` stays frozen at the bridge release).
 * See `lib/desktopManifest.ts` for the shared manifest-resolution/redirect logic.
 */

import { resolveDesktopDownload } from "@/lib/desktopManifest";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return resolveDesktopDownload("tim-linux-x64", ".AppImage");
}
