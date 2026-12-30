# shellcheck shell=bash
# What macos.sh and linux.sh share (README.md). Sourced, never run. The caller sets `here` (this folder), `out` (the
# run's folder) and `logs` (where its lines go) before calling anything here.

PORT=8899
BASE_URL="http://127.0.0.1:$PORT"
METADATA_URL="$BASE_URL/metadata.json"
# Every wait polls for what it waits for and gives up at its own bound; none sleeps for a fixed time.
APP_WAIT=90
UPDATE_WAIT=240

ok() { echo "ok: $*"; }
note() { echo "note: $*"; }
fail() {
  echo "FAILED: $*" >&2
  echo "::error title=update-pair::$*"
  exit 1
}

# waits <seconds> <command...>: true once <command> succeeds, polled twice a second; false at the deadline.
waits() {
  local deadline=$((SECONDS + $1))
  shift
  until "$@"; do
    ((SECONDS < deadline)) || return 1
    sleep 0.5
  done
}

pair() { python3 -I "$here/pair.py" "$@"; }

# The build number release builds stamp for X.Y.Z (publish-macos-variant.sh, upload-desktop.sh).
build_number() {
  local major minor patch
  IFS=. read -r major minor patch <<<"$1"
  echo $((10#$major * 10000 + 10#$minor * 100 + 10#$patch))
}

# The versions build wrote, for run.
save_versions() { printf 'old=%s\nnew=%s\n' "$1" "$2" >"$out/versions"; }
load_versions() {
  [[ -f "$out/versions" ]] || fail "no $out/versions: run build first"
  old_version="$(sed -n 's/^old=//p' "$out/versions")"
  new_version="$(sed -n 's/^new=//p' "$out/versions")"
}

answers() { curl -fsS -o /dev/null --max-time 2 "$METADATA_URL"; }

# The manifest and N, from $out/serve on 127.0.0.1 only, until the run ends.
serve() {
  if answers; then fail "127.0.0.1:$PORT already answers: another server would serve this run"; fi
  python3 -I -m http.server "$PORT" --bind 127.0.0.1 --directory "$out/serve" >"$logs/server.log" 2>&1 &
  server_pid=$!
  waits 30 answers || fail "the manifest server did not answer on $METADATA_URL within 30 s"
  ok "the manifest at $METADATA_URL offers $new_version on Tim's keys"
}

# harness_root data|state: Harness's folder of that kind, as the app finds it (lib/core/harness_home.dart): ~/.harness
# off Linux; on Linux the XDG roots, unless a ~/.harness exists and the XDG data root holds no .harness-root marker.
harness_root() {
  local data="${XDG_DATA_HOME:-$HOME/.local/share}/harness" state="${XDG_STATE_HOME:-$HOME/.local/state}/harness"
  if [[ "$(uname -s)" != Linux || (! -f "$data/.harness-root" && -e "$HOME/.harness") ]]; then
    echo "$HOME/.harness"
  elif [[ "$1" == data ]]; then
    echo "$data"
  else
    echo "$state"
  fi
}

# The settings N-1 starts with: the run's marker beside whatever is there (HarnessFileStore's state.json).
seed_settings() {
  state="$(harness_root data)/desktop-app-v2/state.json"
  token="update-pair-$RANDOM$RANDOM"
  pair seed-state "$state" "$token" >/dev/null || fail "could not put the run's marker in $state"
}

# drive <N-1 checkout> <install> <pid> [<tauri key>]: N-1's own updater installs N over <install> (drive_old_updater.dart),
# with the app's pid; the app is then ended as its own exit(0) would. It runs beside test/, not in it: it changes the
# installed app in the real home, which the tests' guard rightly refuses (#6473).
drive() {
  local old="$1" install="$2" pid="$3" key="${4:-}"
  mkdir -p "$old/desktop/update_pair"
  mkdir -p "$out/driver-home"
  cp "$here/drive_old_updater.dart" "$old/desktop/update_pair/update_pair_drive_test.dart"
  pair state-keys "$state" "$out/settings-before" || fail "N-1's settings could not be read before the update"
  # The environment N-1 was started with, for its swap's helper (drive_old_updater.dart says why). Kept out of logs.
  env -0 >"$out/environment"
  if ! (
    cd "$old/desktop"
    # A home of the driver's own, which it refuses to start without: no guard protects the real one there.
    export HOME="$out/driver-home" UPDATE_PAIR_OUT="$out"
    export UPDATE_PAIR_ENVIRONMENT="$out/environment"
    export UPDATE_PAIR_METADATA="$METADATA_URL" UPDATE_PAIR_RUNNING="$old_version" UPDATE_PAIR_EXPECTED="$new_version"
    export UPDATE_PAIR_ARCH="$arch" UPDATE_PAIR_PID="$pid" UPDATE_PAIR_INSTALL="$install" UPDATE_PAIR_TAURI_KEY="$key"
    flutter test --no-pub update_pair/update_pair_drive_test.dart
  ) >"$logs/drive.log" 2>&1; then
    tail -n 40 "$logs/drive.log" >&2
    fail "N-1's updater did not install $new_version (drive.log)"
  fi
  grep 'update-pair:' "$logs/drive.log" || true
  ok "N-1's own updater checked, downloaded, verified and staged $new_version, and handed it to its swap"
  kill -TERM "$pid" 2>/dev/null || true
  waits 30 gone "$pid" || fail "N-1 (pid $pid) did not quit within 30 s of TERM"
  ok "N-1 quit, as it does after Update"
}

gone() { ! kill -0 "$1" 2>/dev/null; }

# The settings after the update: the marker, and every setting N-1 had.
check_settings() {
  local said
  said="$(pair check-state "$state" "$token" "$out/settings-before" 2>&1)" || fail "${said#pair: }"
  ok "the settings carried over: ${said#pair: }"
}

keep_app_logs() {
  local file
  for file in "$(harness_root state)"/logs/app-*.log; do
    [[ -f "$file" ]] && cp "$file" "$logs/"
  done
  return 0
}
