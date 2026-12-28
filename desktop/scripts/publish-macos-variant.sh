#!/usr/bin/env bash
# Publish ONE of the two macOS builds: build -> pin its renderer -> sign it -> hand the bundle to
# scripts/upload-desktop.sh --no-build, which packages, notarizes, uploads and merges the manifest
# through its flags and env overrides. --no-build accepts an existing APP_BUNDLE so
# build-macos-variants.py can compile once and derive both renderers. See RELEASE.md.
#
# Usage:
#   bash scripts/publish-macos-variant.sh intel 1.2.4                # tim-macos       — Skia
#   bash scripts/publish-macos-variant.sh apple-silicon 1.2.4        # tim-macos-arm64 — Impeller
#   bash scripts/publish-macos-variant.sh intel 1.2.4 --build-only   # build + pin + sign, publish nothing
#   bash scripts/publish-macos-variant.sh apple-silicon 1.2.4 --unsigned   # build and check it, no more: no certificate
#   bash scripts/publish-macos-variant.sh intel 1.2.4 --no-notarize  # forwarded to upload-desktop.sh
#   bash scripts/publish-macos-variant.sh intel 1.2.4 --build-only --dart-define=HARNESS_GRID_SURFACE=true
#                                                                    # forwarded to flutter build only
#   (x64 / x86_64 are accepted for intel, arm64 / aarch64 for apple-silicon.)
#
# ONE universal app, two bundles. Flutter renders macOS with Impeller by default, and Intel users
# report the app stuttering while Apple Silicon renders it fine — the one thing that differs between
# them running the same universal build is the GPU Impeller drives. A release build can only opt out
# through Info.plist (`FLTEnableImpeller`; the engine compiles its switches out of release), and an
# Info.plist belongs to a bundle, so choosing by CPU means shipping two. Both stay universal
# (arm64 + x86_64): either one still launches on any Mac, which the Intel one has to (below).
#
# The Intel build is on the key without a CPU, `tim-macos`, which every Mac reads and the website download
# serves (`tim-macos-dmg`): a new visitor gets a build that works on whatever Mac they have. Apple Silicon
# takes the newer of it and tim-macos-arm64 (lib/update/desktop_updater.dart — the keys below must match
# it).
#
# The version is REQUIRED: two runs have to publish one version, and upload-desktop.sh's auto-bump
# reads the manifest, so the second run would see the first one's upload and bump again.
#
# OTA_KEY, DMG_KEY, GCS_PATH and DMG_GCS_PATH are set here per build and override the caller's, so the
# two runs can never write each other's keys or paths. Everything else upload-desktop.sh reads
# (GCS_BUCKET, METADATA_PATH, SIGN_IDENTITY, NOTARY_PROFILE, ...) passes straight through.
set -euo pipefail
set +x

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"   # repository root
# An override is accepted only with --no-build and passed to upload-desktop.sh.
APP_BUNDLE="${APP_BUNDLE:-$APP_DIR/build/macos/Build/Products/Release/Harness.app}"
PLIST="$APP_BUNDLE/Contents/Info.plist"
SIGN_IDENTITY="${SIGN_IDENTITY:-Developer ID Application}"   # same default as upload-desktop.sh

die() { echo "error: $*" >&2; exit 1; }

usage() {
  echo "usage: bash scripts/publish-macos-variant.sh <intel|apple-silicon> <X.Y.Z> [--build-only] [--unsigned] [--no-build] [--no-notarize] [--dart-define=KEY=VALUE ...] [--performance-measurement-file=PATH]" >&2
  exit 1
}

# --- args ---
[ $# -ge 2 ] || usage
VARIANT="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"   # macOS bash 3.2 has no ${1,,}
VER="$2"
shift 2
BUILD_ONLY=0
UNSIGNED=0
DO_BUILD=1
DO_NOTARIZE=1
# Handed to `flutter build` and nowhere else — upload-desktop.sh --no-build never builds. A release
# passes none; .github/workflows/desktop-internal-build.yml passes the tester's flags.
DART_DEFINES=()
PERFORMANCE_ARGS=()
for arg in "$@"; do
  case "$arg" in
    --build-only)    BUILD_ONLY=1 ;;
    --unsigned)      UNSIGNED=1 ;;
    --no-build)      DO_BUILD=0 ;;
    --no-notarize)   DO_NOTARIZE=0 ;;
    --dart-define=*) DART_DEFINES+=("$arg") ;;
    --performance-measurement-file=*) PERFORMANCE_ARGS+=("$arg") ;;
    *) die "unknown argument '$arg' — see usage for supported build options; the version is explicit, so there is nothing to bump" ;;
  esac
done

# --- the two builds. Keys MUST match _otaKeyMacOS / _otaKeyMacOSArm64 in lib/update/desktop_updater.dart ---
case "$VARIANT" in
  intel|x64|x86_64)
    VARIANT=intel;         RENDERER=skia;     OTA_KEY=tim-macos;       ARTIFACT=Tim-macos ;;
  apple-silicon|arm64|aarch64)
    VARIANT=apple-silicon; RENDERER=impeller; OTA_KEY=tim-macos-arm64; ARTIFACT=Tim-macos-arm64 ;;
  *) usage ;;
esac

[[ "$VER" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || die "version '$VER' must look like X.Y.Z"
# Same formula as build_number_for() in upload-desktop.sh — keep the two in step, so a bundle built
# here carries the CFBundleVersion that script would have stamped.
BUILD_NUM=$(( 10#${BASH_REMATCH[1]} * 10000 + 10#${BASH_REMATCH[2]} * 100 + 10#${BASH_REMATCH[3]} ))

[ "$(uname -s)" = Darwin ] || die "a macOS build needs a macOS host"

# --- build, or derive a renderer variant from an explicitly supplied build ---
if [ "$DO_BUILD" -eq 0 ]; then
  [ "$UNSIGNED" -eq 0 ] || die "--unsigned builds, so it cannot go with --no-build"
  [ "${#DART_DEFINES[@]}" -eq 0 ] || die "--dart-define cannot be applied with --no-build"
  [ "${#PERFORMANCE_ARGS[@]}" -eq 0 ] || die "performance measurement requires a build"
  echo ">> using the existing universal app for $VARIANT $VER"
else
  command -v flutter >/dev/null 2>&1 || die "flutter not found"
  [ "$APP_BUNDLE" = "$APP_DIR/build/macos/Build/Products/Release/Harness.app" ] \
    || die "APP_BUNDLE is only supported with --no-build"
  echo ">> building the $VARIANT build $VER (build $BUILD_NUM), rendering on $RENDERER"
  # Names only: a define's value can be a credential (GRID_API_TOKEN is one).
  for define in ${DART_DEFINES[@]+"${DART_DEFINES[@]}"}; do
    define="${define#--dart-define=}"
    echo "   dart-define ${define%%=*}"
  done
  # An incremental Xcode build can skip re-stamping Info.plist and leave an old version.
  rm -rf "$APP_BUNDLE"
  # Flutter hands FLUTTER_XCODE_* to xcodebuild as settings: Xcode signs nothing and needs no certificate. sign_app does.
  # An empty array under set -u needs this expansion on macOS bash 3.2.
  ( cd "$APP_DIR" && export FLUTTER_XCODE_CODE_SIGNING_ALLOWED=NO FLUTTER_XCODE_CODE_SIGNING_REQUIRED=NO &&
    flutter build macos --release --build-name="$VER" --build-number="$BUILD_NUM" \
      ${DART_DEFINES[@]+"${DART_DEFINES[@]}"} ${PERFORMANCE_ARGS[@]+"${PERFORMANCE_ARGS[@]}"} )
fi
[ -d "$APP_BUNDLE" ] || die "app bundle missing after the build: $APP_BUNDLE"
# A copied app must be the requested build and keep both architectures. Renderer
# selection changes Info.plist only; it must never turn an old/thin app into a release.
[ "$(plutil -extract CFBundleShortVersionString raw "$PLIST")" = "$VER" ] \
  || die "app version differs from $VER"
[ "$(plutil -extract CFBundleVersion raw "$PLIST")" = "$BUILD_NUM" ] \
  || die "app build number differs from $BUILD_NUM"
for binary in "$APP_BUNDLE/Contents/MacOS/Harness" \
              "$APP_BUNDLE/Contents/Frameworks/App.framework/App" \
              "$APP_BUNDLE/Contents/Frameworks/FlutterMacOS.framework/FlutterMacOS"; do
  for arch in arm64 x86_64; do   # one at a time: Xcode 27.3's lipo refuses two
    lipo "$binary" -verify_arch "$arch" || die "not a universal macOS binary: $binary"
  done
done
if [ "$UNSIGNED" -eq 1 ]; then
  echo ">> --unsigned: $VER is built and checked, neither pinned nor signed: $APP_BUNDLE"
  exit 0
fi

# --- pin the renderer ---
renderer_key() { /usr/libexec/PlistBuddy -c "Print :FLTEnableImpeller" "$PLIST" 2>/dev/null || true; }

case "$RENDERER" in
  impeller)
    # Nothing to write — Impeller is the engine's default. Only something to rule out: an opt-out
    # committed to macos/Runner/Info.plist would quietly put Apple Silicon on Skia as well.
    got="$(renderer_key)"
    [ -z "$got" ] || [ "$got" = true ] \
      || die "Info.plist carries FLTEnableImpeller=$got — the Apple Silicon build must render on Impeller"
    ;;
  skia)
    # Delete-then-Add: `Set` fails on a key the source Info.plist does not have.
    /usr/libexec/PlistBuddy -c "Delete :FLTEnableImpeller" "$PLIST" 2>/dev/null || true
    /usr/libexec/PlistBuddy -c "Add :FLTEnableImpeller bool false" "$PLIST"
    # Read back: a build that quietly kept Impeller looks exactly like a fix that did not work, and
    # finding that out costs a release cycle and a user.
    [ "$(renderer_key)" = false ] || die "FLTEnableImpeller did not stick in $PLIST"
    ;;
esac

# --- sign it: the one place a macOS release is signed, by hand or in CI ---
# What macOS knows the app by, as `codesign -d -r-` prints it: the requirement Xcode wrote into every release until this
# script signed them. With another one, macOS would ask for each permission again after an update, and for the saved
# sign-in; codesign's own default is another one.
REQUIREMENT='designated => anchor apple generic and identifier "ai.autonomous.harness" and (certificate leaf[field.1.2.840.113635.100.6.1.9] /* exists */ or certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = "54DJVWMJCC")'
entitlements() { codesign -d --entitlements - --xml "$APP_BUNDLE" 2>/dev/null | plutil -convert xml1 -o - -; }

sign_app() {
  local code wanted
  wanted="$(mktemp)"
  # Without the file's comments: macOS reads the entitlements out of the signature, and refuses a comment there.
  plutil -convert xml1 -o "$wanted" "$APP_DIR/macos/Runner/Release.entitlements"
  # From the inside out: the app's signature seals the frameworks', which carry neither the hardened runtime nor
  # entitlements, as Flutter signs them. A secure timestamp on each: notarization refuses one without.
  for code in "$APP_BUNDLE"/Contents/Frameworks/*; do
    codesign --force --sign "$SIGN_IDENTITY" --timestamp "$code"
  done
  codesign --force --sign "$SIGN_IDENTITY" --timestamp --options runtime --entitlements "$wanted" \
    -r="$REQUIREMENT" "$APP_BUNDLE"
  [ "$(entitlements)" = "$(cat "$wanted")" ] || die "the app was not signed with Release.entitlements"
  rm -f "$wanted"
}
echo ">> signing $APP_BUNDLE ($SIGN_IDENTITY)"
sign_app

# Fail here rather than at Apple's notary ten minutes later.
[ "$(codesign -d -r- "$APP_BUNDLE" 2>/dev/null)" = "$REQUIREMENT" ] || die "the app's designated requirement changed"
# -R: a signature of another certificate is whole too, and only the updater of the people who have the app would refuse it.
codesign --verify --deep --strict -R="${REQUIREMENT#designated => }" "$APP_BUNDLE" \
  || die "the signature does not verify, or is another certificate's: $APP_BUNDLE"
# Captured, not piped into `grep -q`: grep exiting early SIGPIPEs codesign, which pipefail reports.
SIGNATURE="$(codesign -dv "$APP_BUNDLE" 2>&1)"
[[ "$SIGNATURE" == *"flags="*"runtime"* ]] || die "hardened runtime missing — notarization would reject it"
KEY="$(renderer_key)"
echo ">> $VARIANT build $VER ready: $RENDERER (FLTEnableImpeller=${KEY:-unset, the engine default})"

if [ "$BUILD_ONLY" -eq 1 ]; then
  echo ">> --build-only: nothing published. The bundle is at $APP_BUNDLE"
  exit 0
fi

# --- publish the selected bundle ---
export APP_BUNDLE OTA_KEY
export DMG_KEY="$OTA_KEY-dmg"
export GCS_PATH="harness/desktop/$VER/$ARTIFACT.zip"
export DMG_GCS_PATH="harness/desktop/$VER/$ARTIFACT.dmg"
set -- --no-build "$VER"
[ "$DO_NOTARIZE" -eq 1 ] || set -- "$@" --no-notarize
exec bash "$APP_DIR/scripts/upload-desktop.sh" "$@"
