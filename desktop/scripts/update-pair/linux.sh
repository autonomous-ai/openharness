#!/usr/bin/env bash
# The update pair on Linux (README.md): an AppImage installed as the website installed it before Tim
# (~/.local/opt/Harness.AppImage and its harness.desktop) updates to the bridge and is Tim's AppImage in place.
#
#   bash desktop/scripts/update-pair/linux.sh build <N-1 checkout> <vX.Y.Z_desktop> <out>
#   bash desktop/scripts/update-pair/linux.sh run <N-1 checkout> <out>
#
# build: N-1 with the release tag's own package-desktop-linux.sh, as that release's version; N with this checkout's,
# `--bridge`, the next patch; N's Harness-linux AppImage signed by sign-desktop-linux.sh --bridge with a key pair made
# for this run, whose public half the run's update check trusts in place of Harness's pinned one; offered on the old
# key from 127.0.0.1:8899. Both are built as a release builds them, with no --dart-define: they also ask the public
# manifest, and are offered nothing there that a test presses.
# run: installs N-1, opens it, has N-1's own updater install N (drive_old_updater.dart), and checks what the person
# has then; under its own Xvfb display and session bus. Prints `ok:` lines and stops at the first `FAILED:`.
# It changes ~/.local and ~/.harness, so it runs on a GitHub-hosted runner only. It needs APPIMAGETOOL (build),
# minisign (build), FUSE's fusermount3 and xvfb-run (run).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
desktop="$(dirname "$(dirname "$here")")"
# shellcheck source=desktop/scripts/update-pair/lib.sh
source "$here/lib.sh"

case "$(uname -m)" in
  x86_64) arch=x64 other=arm64 ;;
  aarch64) arch=arm64 other=x64 ;;
  *) echo "linux.sh: $(uname -m) is not a Linux this builds for" >&2 && exit 2 ;;
esac
OPT="$HOME/.local/opt"
HARNESS="$OPT/Harness.AppImage"
TIM="$OPT/Tim.AppImage"
ENTRY="$HOME/.local/share/applications/harness.desktop"
ICON="$HOME/.local/share/icons/harness.png"

usage() {
  echo "usage: linux.sh build <N-1 checkout> <vX.Y.Z_desktop> <out> | linux.sh run <N-1 checkout> <out>" >&2
  exit 2
}
[[ "$(uname -s)" == Linux ]] || usage
if [[ "${GITHUB_ACTIONS:-}" != true ]]; then
  echo "linux.sh: runs on GitHub Actions only (it changes ~/.local)" >&2
  exit 2
fi

build() {
  local old="$1" versions
  versions="$(pair versions "$2")" || fail "$2 is not a desktop release tag"
  old_version="$(sed -n 's/^old=//p' <<<"$versions")"
  new_version="$(sed -n 's/^new=//p' <<<"$versions")"
  : "${APPIMAGETOOL:?set APPIMAGETOOL, as release-desktop.yml does}"
  command -v minisign >/dev/null || fail "minisign is not on PATH (device-app/scripts/release-setup.sh minisign)"

  (cd "$old/desktop" && flutter pub get) >"$logs/pub-n1.log" 2>&1 || fail "flutter pub get failed in N-1's checkout"
  bash "$old/desktop/scripts/package-desktop-linux.sh" "$old_version" >"$logs/build-n1.log" 2>&1 \
    || { tail -n 60 "$logs/build-n1.log" >&2; fail "N-1's package-desktop-linux.sh failed (build-n1.log)"; }
  mkdir -p "$out/n1"
  cp "$old/desktop/build/linux-release/Harness-linux-$arch.AppImage" "$out/n1/Harness.AppImage"
  ok "N-1 is $2's Harness-linux-$arch.AppImage, $old_version"

  bash "$desktop/scripts/package-desktop-linux.sh" "$new_version" --bridge >"$logs/build-n.log" 2>&1 \
    || { tail -n 60 "$logs/build-n.log" >&2; fail "N's package-desktop-linux.sh --bridge failed (build-n.log)"; }
  # This run's own folder: the key pair's secret half lives only here.
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  mkdir "$work/release"
  cp "$desktop/build/linux-release/"*"-linux-$arch.AppImage"* "$work/release/"
  # sign-desktop-linux.sh signs both architectures' files. This runner built one: the other's names hold copies of
  # its bytes, signed and never served.
  for name in Tim Harness; do
    cp "$work/release/$name-linux-$arch.AppImage" "$work/release/$name-linux-$other.AppImage"
    (cd "$work/release" && sha256sum "$name-linux-$other.AppImage" >"$name-linux-$other.AppImage.sha256")
  done
  # This run's key pair, with no password; its secret half goes with $work.
  minisign -G -W -p "$work/update.pub" -s "$work/update.key" >/dev/null
  TAURI_SIGNING_PRIVATE_KEY="$(base64 -w0 <"$work/update.key")" TAURI_SIGNING_PRIVATE_KEY_PASSWORD='' \
    bash "$desktop/scripts/sign-desktop-linux.sh" "$new_version" "$work/release" --bridge >"$logs/sign-n.log" 2>&1 \
    || { cat "$logs/sign-n.log" >&2; fail "sign-desktop-linux.sh --bridge did not sign N"; }
  # Tauri's form of the public key, as tauri_signature.dart pins Harness's.
  base64 -w0 <"$work/update.pub" >"$out/tauri-key"
  pair manifest linux "$arch" "$new_version" "$work/release/Harness-linux-$arch.AppImage" "$out/serve" "$BASE_URL" \
    "$work/release/Harness-linux-$arch.AppImage.sig"
  save_versions "$old_version" "$new_version"
  ok "N is this branch's Harness-linux-$arch.AppImage, $new_version, signed for that name with this run's key"
}

# app_pid <AppImage>: the app started from that AppImage, running from the runtime's mount.
app_pid() {
  local proc
  for proc in /proc/[0-9]*; do
    [[ "$(readlink "$proc/exe" 2>/dev/null)" == */usr/bin/harness ]] || continue
    if grep -sqzFx -- "APPIMAGE=$1" "$proc/environ"; then
      echo "${proc#/proc/}"
      return 0
    fi
  done
  return 1
}
moved() { app_pid "$TIM" >/dev/null && [[ ! -e "$HARNESS" && ! -e "$HARNESS.prev" ]]; }
entry_execs() { grep -qxF "Exec=$1 %u" "$ENTRY" 2>/dev/null; }

cleanup() {
  set +e
  local pid
  for image in "$HARNESS" "$TIM"; do
    pid="$(app_pid "$image")" && kill -TERM "$pid"
  done
  [[ -z "${server_pid:-}" ]] || kill "$server_pid"
  ls -d "$OPT"/* >"$logs/opt-at-exit.txt" 2>&1
  cp "$ENTRY" "$logs/harness.desktop-at-exit" 2>/dev/null
  keep_app_logs
}

run() {
  local old="$1" pid expected
  load_versions
  [[ -f "$out/n1/Harness.AppImage" ]] || fail "no N-1 in $out: run build first"
  for path in "$HARNESS" "$TIM" "$ENTRY"; do
    [[ ! -e "$path" ]] || fail "$path is already here: this runner is not fresh"
  done
  command -v fusermount3 >/dev/null || command -v fusermount >/dev/null || fail "no fusermount: an AppImage cannot mount"
  trap cleanup EXIT

  # --- N-1 as the website installed it before Tim (website/scripts/desktop-install.sh at the release tag)
  mkdir -p "$OPT" "$(dirname "$ENTRY")" "$(dirname "$ICON")"
  cp "$out/n1/Harness.AppImage" "$HARNESS"
  chmod +x "$HARNESS"
  # The installer's icon step, best effort there as here.
  mkdir -p "$out/icon"
  (cd "$out/icon" && "$HARNESS" --appimage-extract harness.png >/dev/null 2>&1 && cp squashfs-root/harness.png "$ICON") \
    || true
  cat >"$ENTRY" <<EOF
[Desktop Entry]
Type=Application
Name=Harness
Comment=Attach terminals to the agents running on your Harness machines
Exec=$HARNESS %u
MimeType=x-scheme-handler/harness;
Icon=$ICON
Terminal=false
Categories=Development;
StartupWMClass=com.autonomous.harness
EOF
  ok "$HARNESS ($old_version) is installed with its harness.desktop"
  seed_settings
  serve
  # As the installer opens it, in a session of its own.
  setsid "$HARNESS" >"$logs/n1-output.log" 2>&1 </dev/null &
  waits "$APP_WAIT" app_pid "$HARNESS" >/dev/null || fail "N-1 did not start from $HARNESS within $APP_WAIT s"
  pid="$(app_pid "$HARNESS")" || fail "N-1 stopped running from $HARNESS"
  ok "N-1 runs from $HARNESS (pid $pid)"

  # --- the update, by N-1's own updater; N then moves itself
  drive "$old" "$HARNESS" "$pid" "$(cat "$out/tauri-key")"
  if ! waits "$MOVE_WAIT" moved; then
    ls -la "$OPT" >&2 || true
    fail "within $MOVE_WAIT s of N-1 quitting, Tim did not run from $TIM with no $HARNESS left"
  fi
  ok "Tim runs from $TIM"

  # --- what the person has now
  expected="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["desktop-linux-" + sys.argv[2]]["sha256"])' \
    "$out/serve/metadata.json" "$arch")"
  [[ "$(sha256sum <"$TIM" | cut -d' ' -f1)" == "$expected" ]] || fail "$TIM is not the AppImage N-1 downloaded"
  ok "$TIM is N's AppImage, $new_version"
  ok "no Harness.AppImage or Harness.AppImage.prev is left in $OPT"
  check_logged "moving Harness.AppImage to Tim.AppImage"
  waits 60 entry_execs "$TIM" || fail "harness.desktop does not start $TIM: $(grep '^Exec=' "$ENTRY" || echo 'no Exec=')"
  grep -qxF "Name=Tim" "$ENTRY" || fail "harness.desktop is not named Tim: $(grep '^Name=' "$ENTRY")"
  ok "harness.desktop starts $TIM and is named Tim"
  pid="$(app_pid "$TIM")" || fail "Tim stopped running from $TIM"
  kill -TERM "$pid"
  waits 30 gone "$pid" || fail "Tim (pid $pid) did not quit within 30 s of TERM"
  check_settings
  echo "update-pair: Linux $old_version -> $new_version passed"
}

[[ $# -ge 1 ]] || usage
command="$1"
shift
case "$command:$#" in
  build:3) out="$3" ;;
  run:2) out="$2" ;;
  *) usage ;;
esac
# run has a display and a session bus of its own, which end with it. xvfb-run hands the app its XAUTHORITY.
if [[ "$command" == run && -z "${UPDATE_PAIR_OWN_DISPLAY:-}" ]]; then
  UPDATE_PAIR_OWN_DISPLAY=1 exec xvfb-run -a -s '-screen 0 1280x800x24' dbus-run-session -- bash "$0" run "$@"
fi
mkdir -p "$out"
out="$(cd "$out" && pwd)"
logs="$out/logs"
mkdir -p "$logs"
case "$command" in
  build) build "$(cd "$1" && pwd)" "$2" ;;
  run) run "$(cd "$1" && pwd)" ;;
esac
