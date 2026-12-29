#!/usr/bin/env bash
# verify-node-shasums.sh <SHASUMS256.txt> <SHASUMS256.txt.sig>: exits 0 only when nodejs.org's checksum list carries a
# valid signature from a Node release key. Both Node runtime publishers run it before they check any archive against
# the list (#5422): desktop/scripts/publish-managed-node-runtime.sh (macOS, Linux) and
# cli/scripts/publish-node-runtime-windows.sh. A tampered list therefore cannot vouch for a tampered archive.
set -euo pipefail
set +x

SUMS="${1:?usage: verify-node-shasums.sh <SHASUMS256.txt> <SHASUMS256.txt.sig>}"
SIG="${2:?usage: verify-node-shasums.sh <SHASUMS256.txt> <SHASUMS256.txt.sig>}"
# The pinned keyring is nodejs/release-keys at 481637f8 (2026-09-01): the active release keys as a gpg keyring.
# Moving the pin is a reviewed change, and both lines move together.
# NODE_RELEASE_KEYRING_URL and _SHA256 are for the tests' fake keyring. Set together they replace the trust root, so
# a real publish sets neither; one set alone fails the pin.
KEYRING_URL="${NODE_RELEASE_KEYRING_URL:-https://raw.githubusercontent.com/nodejs/release-keys/481637f813e912c4aa3622d7964ab426c97b8e8d/gpg-only-active-keys/pubring.kbx}"
KEYRING_SHA256="${NODE_RELEASE_KEYRING_SHA256:-140f2ad5260fd62773b6243ce8e1d3009645d558f121b8262c55e383dc285932}"

for command in curl gpgv; do
  command -v "$command" >/dev/null 2>&1 || { echo "error: $command is required" >&2; exit 1; }
done
source "$(dirname "${BASH_SOURCE[0]}")/gcs.sh"   # sha256_of

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

curl -fsSL "$KEYRING_URL" -o "$WORK/pubring.kbx"
[ "$(sha256_of "$WORK/pubring.kbx")" = "$KEYRING_SHA256" ] || {
  echo "error: the Node release keyring (pubring.kbx) does not match its pinned sha256" >&2
  exit 1
}
# gpgv's own report names the temporary folder and is left out: the one line below says what failed.
gpgv --keyring "$WORK/pubring.kbx" "$SIG" "$SUMS" >/dev/null 2>&1 || {
  echo "error: SHASUMS256.txt does not carry a valid signature from a Node release key" >&2
  exit 1
}
