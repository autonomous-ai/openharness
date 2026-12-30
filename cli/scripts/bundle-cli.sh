#!/usr/bin/env bash
# Bundle one CLI release into cli/dist and check it. upload-cli.sh publishes what this leaves there; release.yml runs
# each in a job of its own (RELEASE.md).
#
# Usage: bash cli/scripts/bundle-cli.sh <X.Y.Z>
# Environment: HARNESS_PROCESS_IMAGES_ARTIFACT, the macOS helpers the release's own job built (build-bundle.mjs).
# Prereqs: `npm ci` in cli/. It reaches no bucket and needs no sign-in.
set -euo pipefail

VERSION="${1:-}"
if [[ $# -ne 1 || ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "usage: $0 <X.Y.Z>" >&2
  exit 2
fi
cd "$(dirname "${BASH_SOURCE[0]}")/.."   # cli/

# Required on any computer: a Mac's bundle with no artifact named makes its own native helpers, a release never does.
HARNESS_REQUIRE_PROCESS_IMAGES=1 ADAPTER_VERSION="$VERSION" npm run bundle

for file in cli.js notify.mjs inbox.mjs; do
  [ -f "dist/$file" ] || { echo "error: cli/dist/$file is missing from the bundle" >&2; exit 1; }
done
head -1 dist/cli.js | grep -q '^#!' || { echo "error: dist/cli.js lost its shebang on line 1 (esbuild change?)" >&2; exit 1; }
said="$(node dist/cli.js version)"
[ "$said" = "$VERSION" ] || { echo "error: dist/cli.js reports '$said', not $VERSION (ADAPTER_VERSION not injected)" >&2; exit 1; }
node scripts/test-core-harness-upgrade.mjs dist/cli.js
node scripts/check-lean-bundle.mjs dist/cli.js
node scripts/check-inbox-bundle.mjs dist/inbox.mjs
echo ">> bundled the CLI $VERSION into cli/dist"
