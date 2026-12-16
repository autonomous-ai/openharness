/**
 * `GET /desktop/download-macos` — hand a macOS visitor the current signed `.dmg`.
 *
 * The dmg is deliberately NOT the artifact the in-app updater consumes: `DesktopUpdater` reads the
 * `tim-macos` zip, unpacks it with `ditto`, and replaces the running bundle in place. This route
 * reads a separate `tim-macos-dmg` key, so the first-install and self-update paths cannot break
 * each other. The old `desktop-macos-dmg` key stays frozen at the bridge release (desktop/RELEASE.md).
 * See `lib/desktopManifest.ts` for the shared manifest-resolution/redirect logic, also used by the
 * Linux download routes alongside this one.
 */

import { resolveDesktopDownload } from "@/lib/desktopManifest";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return resolveDesktopDownload("tim-macos-dmg", ".dmg");
}
