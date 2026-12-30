#!/bin/bash
set -euo pipefail

# The Desktop's native window checks. Each builds the app's real AppKit sources with one check file appended, and
# needs no Flutter engine, sign-in, saved app data or shown window. The local Flutter SDK supplies FlutterMacOS only
# for the sources' framework import.
#
#   check_native_window.sh [flutter-sdk]
#       Every mode below at once, the keymap's own check with them (check_keymap_native.sh); prints
#       "Tests <n> passed", n the checks that passed. This is the desktop-macos-native local check, so none of them
#       rots unrun (#5386). The benchmarks and previews must build and finish; their numbers and images are not judged.
#   check_native_window.sh <flutter-sdk> <mode>
#       One of them: --window-layout (the title bar and the native window's layout), --window-zoom, --history,
#       --history-performance and --tab-performance (JSON), --status-preview (HARNESS_NATIVE_STATUS_CAPTURE_DIR from
#       test/workspace_status_test.dart), --agent-messages-preview (to HARNESS_AGENT_MESSAGES_PREVIEW_DIR),
#       --menu-copy (Edit ▸ Copy's pass-on to a field, on private pasteboards),
#       --posted-keys (a ⌘ key another app posts, on events made by the check),
#       --move-to-applications (MoveToApplications.swift alone: the names it finds an installed copy by),
#       --stall-log (MainThreadStallLog.swift alone: its lines while the check's own main thread is held),
#       --clipboard-reader (ClipboardReader.swift alone: private pasteboards whose owners answer late) or
#       --frame-guard (FrameGuard.swift alone: a Metal queue held back, and the pinned Flutter's own class).
#
# The SDK is the argument, else this checkout's Flutter-Generated.xcconfig, else the flutter on PATH.
desktop_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
flutter_sdk="${1:-}"
mode="${2:-}"
if [[ -z "$flutter_sdk" && -f "$desktop_dir/macos/Flutter/ephemeral/Flutter-Generated.xcconfig" ]]; then
  flutter_sdk="$(sed -n 's/^FLUTTER_ROOT=//p' "$desktop_dir/macos/Flutter/ephemeral/Flutter-Generated.xcconfig")"
fi
if [[ -z "$flutter_sdk" ]] && flutter_bin="$(command -v flutter)"; then
  flutter_sdk="$(cd -- "$(dirname -- "$(readlink -f "$flutter_bin")")/.." && pwd)"
fi
framework_dir="$flutter_sdk/bin/cache/artifacts/engine/darwin-x64-release/FlutterMacOS.xcframework/macos-arm64_x86_64"
if [[ ! -d "$framework_dir/FlutterMacOS.framework/Modules" ]]; then
  echo 'Build Harness V2 first, or pass the Flutter SDK path containing its cached macOS release engine.' >&2
  exit 1
fi

if [[ -z "$mode" ]]; then
  run_dir="$(mktemp -d "${TMPDIR:-/tmp}/harness-native-window.XXXXXX")"
  trap 'rm -rf "$run_dir"' EXIT
  # The status preview's input comes from a Dart test. It runs before the rest, so two flutter test runs never
  # share the checkout; the keymap's is the only one after it.
  mkdir "$run_dir/status" "$run_dir/messages"
  (cd "$desktop_dir" && HARNESS_NATIVE_STATUS_CAPTURE_DIR="$run_dir/status" \
    "$flutter_sdk/bin/flutter" test --no-pub test/workspace_status_test.dart) > "$run_dir/status-fixture.log" 2>&1 \
    || { cat "$run_dir/status-fixture.log" >&2; echo 'native window: the status fixture failed' >&2; exit 1; }
  pids=() names=()
  start() {
    local name="$1"; shift
    "$@" > "$run_dir/$name.log" 2>&1 &
    pids+=("$!") names+=("$name")
  }
  start keymap bash "$desktop_dir/tool/check_keymap_native.sh" "$flutter_sdk"
  for check in --window-zoom --history --history-performance --tab-performance --menu-copy --posted-keys \
    --move-to-applications --stall-log --clipboard-reader --clipboard-picture --frame-guard; do
    start "${check#--}" bash "${BASH_SOURCE[0]}" "$flutter_sdk" "$check"
  done
  start status-preview env HARNESS_NATIVE_STATUS_CAPTURE_DIR="$run_dir/status" \
    bash "${BASH_SOURCE[0]}" "$flutter_sdk" --status-preview
  start agent-messages-preview env HARNESS_AGENT_MESSAGES_PREVIEW_DIR="$run_dir/messages" \
    bash "${BASH_SOURCE[0]}" "$flutter_sdk" --agent-messages-preview
  failed=() passed=0
  for index in "${!pids[@]}"; do
    if ! wait "${pids[$index]}"; then failed+=("${names[$index]}"); fi
  done
  # Each check ends with one "<name>: <n> checks passed" line; the benchmarks and previews print none.
  logs=()
  for name in "${names[@]}"; do logs+=("$run_dir/$name.log"); done
  for count in $(cat "${logs[@]}" | sed -n 's/^[^:]*: \([0-9][0-9]*\) checks passed.*/\1/p'); do
    passed=$((passed + count))
  done
  if (( ${#failed[@]} )); then
    for name in "${failed[@]}"; do
      echo "== native window: $name failed" >&2
      tail -n 40 "$run_dir/$name.log" >&2
    done
    exit 1
  fi
  grep -h '^[^:]*: [0-9][0-9]* checks passed' "${logs[@]}" || true
  echo "Tests $passed passed"
  exit 0
fi

check_dir="$(mktemp -d "${TMPDIR:-/tmp}/harness-native-window.XXXXXX")"
trap 'rm -rf "$check_dir"' EXIT
optimization=(-Onone)
link_flags=()
case "$mode" in
  --window-layout) check_source="$desktop_dir/tool/swarm_titlebar_checks.swift" ;;
  --window-zoom) check_source="$desktop_dir/tool/window_zoom_checks.swift" ;;
  --history) check_source="$desktop_dir/tool/history_menu_checks.swift" ;;
  --history-performance) check_source="$desktop_dir/tool/history_menu_checks.swift"; optimization=(-O) ;;
  --tab-performance) check_source="$desktop_dir/tool/tab_activity_benchmark.swift"; optimization=(-O) ;;
  --status-preview) check_source="$desktop_dir/tool/status_theme_preview.swift" ;;
  --agent-messages-preview) check_source="$desktop_dir/tool/agent_messages_preview.swift" ;;
  --menu-copy) check_source="$desktop_dir/tool/menu_copy_checks.swift" ;;
  --posted-keys) check_source="$desktop_dir/tool/posted_keys_checks.swift" ;;
  --clipboard-picture) check_source="$desktop_dir/tool/clipboard_picture_checks.swift"; optimization=(-O) ;;
  --move-to-applications) check_source="$desktop_dir/tool/move_to_applications_checks.swift" ;;
  --stall-log) check_source="$desktop_dir/tool/stall_log_checks.swift" ;;
  --clipboard-reader) check_source="$desktop_dir/tool/clipboard_reader_checks.swift" ;;
  --frame-guard) check_source="$desktop_dir/tool/frame_guard_checks.swift" ;;
  *) echo "Unknown mode $mode" >&2; exit 2 ;;
esac
if [[ "$mode" == --clipboard-picture ]]; then
  cat "$desktop_dir/macos/Runner/ClipboardReader.swift" > "$check_dir/main.swift"
  sed -n '/^enum ClipboardPicture {/,/^}/p' "$desktop_dir/macos/Runner/MainFlutterWindow.swift" >> "$check_dir/main.swift"
elif [[ "$mode" == --move-to-applications ]]; then
  # It stands alone: no window, title bar or keymap.
  cat "$desktop_dir/macos/Runner/MoveToApplications.swift" > "$check_dir/main.swift"
elif [[ "$mode" == --stall-log ]]; then
  # It stands alone too. Exported, the check's own functions are what dladdr names in a line's place.
  cat "$desktop_dir/macos/Runner/MainThreadStallLog.swift" > "$check_dir/main.swift"
  link_flags=(-Xlinker -export_dynamic)
elif [[ "$mode" == --clipboard-reader ]]; then
  cat "$desktop_dir/macos/Runner/ClipboardReader.swift" > "$check_dir/main.swift"
elif [[ "$mode" == --frame-guard ]]; then
  cat "$desktop_dir/macos/Runner/FrameGuard.swift" > "$check_dir/main.swift"
else
  cat "$desktop_dir/macos/Runner/HarnessKeymap.swift" > "$check_dir/main.swift"
  cat "$desktop_dir/macos/Runner/ClipboardReader.swift" >> "$check_dir/main.swift"
  # The title bar shares menu ordering with the window. Include that production
  # helper without booting the Flutter window or its account/runtime services.
  sed -n '/^enum HarnessAppMenu {/,$p' "$desktop_dir/macos/Runner/MainFlutterWindow.swift" >> "$check_dir/main.swift"
  cat "$desktop_dir/macos/Runner/SwarmTitlebar.swift" >> "$check_dir/main.swift"
fi
cat "$check_source" >> "$check_dir/main.swift"
xcrun swiftc -swift-version 5 "${optimization[@]}" -module-cache-path "$check_dir/module-cache" \
  -F "$framework_dir" -framework FlutterMacOS \
  -Xlinker -rpath -Xlinker "$framework_dir" ${link_flags[@]+"${link_flags[@]}"} \
  "$check_dir/main.swift" -o "$check_dir/check-native-window"
# --window-layout and --window-zoom create a hidden NSWindow. They never show
# the window, boot Flutter, connect to agents or read saved app data.
HARNESS_TITLEBAR_ASSETS="$desktop_dir/assets" "$check_dir/check-native-window" "$mode"
