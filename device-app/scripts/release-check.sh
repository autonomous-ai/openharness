#!/usr/bin/env bash
# Checks a Harness Device release in DIR (what release-build.sh wrote on this OS) before anything is published.
# PUBKEY is the updater's public key as tauri.conf.json holds it (base64). --notarized adds Apple's checks on macOS and
# --signed Authenticode's on Windows, which a local or test build cannot pass.
# Prints "ok: <check>" for each check, or "FAILED: <check>" and exits 1 at the first that fails.
set -euo pipefail

case "$(uname -s)" in
  Darwin) os=macos flag=--notarized ;;
  Linux) os=linux flag="" ;;
  # Git Bash, which runs a Windows job's bash steps.
  MINGW* | MSYS* | CYGWIN*) os=windows flag=--signed ;;
  *)
    echo "release-check: checks on macOS, Linux or Windows only" >&2
    exit 2
    ;;
esac
if ! [[ $# -eq 3 || ($# -eq 4 && -n "$flag" && "$4" == "$flag") ]]; then
  echo "usage: release-check.sh DIR VERSION PUBKEY [--notarized on macOS | --signed on Windows]" >&2
  exit 2
fi
dir="$1" version="$2" pubkey="$3" vendor_checks="${4:-}"
dmg="$dir/Harness-Device.dmg"
archive="$dir/Harness-Device.app.tar.gz"

work="$(mktemp -d)"
mounted=""
cleanup() {
  # Never delete through a mount: a dmg that will not detach fails the run instead.
  if [[ -n "$mounted" ]]; then
    hdiutil detach -quiet "$work/dmg" || hdiutil detach -quiet -force "$work/dmg"
  fi
  rm -rf "$work"
}
trap cleanup EXIT

check() {
  local name="$1"
  shift
  if "$@"; then
    echo "ok: $name"
  else
    echo "FAILED: $name"
    exit 1
  fi
}

# Each check is one && chain: errexit is off inside a function called from `if`.
three_files() { [[ -f "$dmg" && -f "$archive" && -f "$archive.sig" ]]; }

universal() {
  local archs
  archs="$(lipo -archs "$1/Contents/MacOS/harness-device")" &&
    [[ "$archs" == "arm64 x86_64" || "$archs" == "x86_64 arm64" ]]
}

at_version() {
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$1/Contents/Info.plist")" == "$version" ]]
}

archive_app() {
  mkdir "$work/archive" &&
    tar -xzf "$archive" -C "$work/archive" &&
    [[ "$(ls -A "$work/archive")" == "Harness Device.app" ]] &&
    universal "$work/archive/Harness Device.app"
}

# The update signature of the file $1, in $1.sig. Tauri writes both the key and the signature base64-wrapped around
# minisign's own format. -H takes the prehashed form alone, the one Tauri writes and a Linux Desktop accepts.
update_signed() {
  local minisig
  minisig="$work/$(basename "$1").minisig" &&
    printf '%s' "$pubkey" | base64 --decode >"$work/key.pub" &&
    base64 --decode <"$1.sig" >"$minisig" &&
    minisign -V -H -q -p "$work/key.pub" -x "$minisig" -m "$1"
}

# The app requires the manifest's version in the trusted comment (requireSignedVersion): tab-separated key:value
# fields, which minisign's global signature covers, so this runs after update_signed, on the file it decoded.
signed_version() {
  local trusted
  trusted="$(sed -n 's/^trusted comment: //p' "$work/$(basename "$1").minisig")" &&
    [[ $'\t'"$trusted"$'\t' == *$'\t'"version:$version"$'\t'* ]]
}

dmg_app() {
  mkdir "$work/dmg" &&
    hdiutil attach -readonly -nobrowse -noautoopen -quiet -mountpoint "$work/dmg" "$dmg" &&
    mounted=1 &&
    at_version "$work/dmg/Harness Device.app" &&
    universal "$work/dmg/Harness Device.app" &&
    [[ -L "$work/dmg/Applications" && "$(readlink "$work/dmg/Applications")" == /Applications ]]
}

notarized_app() { spctl -a -t exec -vv "$1" && xcrun stapler validate "$1"; }

notarized_dmg() { xcrun stapler validate "$dmg" && spctl -a -t open --context context:primary-signature -vv "$dmg"; }

with_signature() { [[ -f "$1" && -f "$1.sig" ]]; }

# An ELF file's magic, then its e_machine: two bytes, little-endian, at offset 18.
elf_machine() {
  [[ "$(od -An -tx1 -N4 "$1" | tr -d ' \n')" == 7f454c46 &&
    "$(od -An -tx1 -j18 -N2 "$1" | tr -d ' \n')" == "$2" ]]
}

# The runtime in front of the AppImage, which Tauri's bundler takes from upstream unpinned (release-build.sh): one
# linked dynamically, the kind that needs libfuse2, names a program interpreter (PT_INTERP, p_type 3) and the static
# one names none. ELF64 little-endian: e_phoff at 32, e_phentsize at 54, e_phnum at 56, each p_type first in its entry.
static_runtime() {
  local offset size count index
  offset="$(od -An -tu8 -j32 -N8 "$1" | tr -d ' \n')" &&
    size="$(od -An -tu2 -j54 -N2 "$1" | tr -d ' \n')" &&
    count="$(od -An -tu2 -j56 -N2 "$1" | tr -d ' \n')" &&
    ((count > 0)) &&
    for ((index = 0; index < count; index++)); do
      [[ "$(od -An -tu4 -j$((offset + index * size)) -N4 "$1" | tr -d ' \n')" != 3 ]] || return 1
    done
}

# Get-AuthenticodeSignature only reads the file. Its path reaches PowerShell through the environment, not the
# command's text: the $env in single quotes is PowerShell's.
# shellcheck disable=SC2016
authenticode_valid() {
  local file
  file="$(cygpath -w "$1")" &&
    SIGNED_FILE="$file" pwsh -NoProfile -NonInteractive -Command \
      'if ((Get-AuthenticodeSignature -LiteralPath $env:SIGNED_FILE).Status -ne "Valid") { exit 1 }'
}

# Every file named $3 (a name or a 7-Zip wildcard) anywhere in the archive $1, read out by 7-Zip (on Windows runners),
# which reads NSIS installers and the uninstaller inside one, into the folder $2.
extract() { 7z e -y -r -bso0 -bsp0 -o"$(cygpath -w "$2")" "$(cygpath -w "$1")" "$3"; }

# The file $3 the archive $1 packs, into the folder $2.
packed() { extract "$@" && [[ -f "$2/$3" ]]; }

# The plugin DLLs the archive $1 carries, into the folder $2: at least one, so an extraction that finds nothing cannot
# pass. NSIS keeps copies of one plugin under $PLUGINSDIR, which -y overwrites with the same file. The folder holds only
# what 7-Zip wrote for *.dll, which matches a name in any case and one that starts with a dot, so it and dlls_signed
# take every file there, under dotglob: bash's *.dll glob would miss a .DLL, and * without dotglob a .x.dll.
packed_dlls() {
  local dll
  extract "$1" "$2" '*.dll' || return 1
  for dll in "$2"/*; do
    [[ -f "$dll" ]] && return 0
  done
  return 1
}

# Each DLL in the folder $1, naming on stderr the first that is not validly signed.
dlls_signed() {
  local dll
  for dll in "$1"/*; do
    authenticode_valid "$dll" || {
      echo "release-check: $(basename "$dll") is not Authenticode-signed" >&2
      return 1
    }
  done
}

# The version resource tauri-build wrote from the version compile was given, compared in PowerShell, whose output would
# end in a CR here.
# shellcheck disable=SC2016
app_version() {
  local file
  file="$(cygpath -w "$1")" &&
    APP_FILE="$file" APP_VERSION="$version" pwsh -NoProfile -NonInteractive -Command \
      'if ((Get-Item -LiteralPath $env:APP_FILE).VersionInfo.ProductVersion -ne $env:APP_VERSION) { exit 1 }'
}

case "$os" in
  macos)
    check "the three files" three_files
    check "the archive holds a universal Harness Device.app" archive_app
    check "the app is $version" at_version "$work/archive/Harness Device.app"
    check "the app's code signature" codesign --verify --deep --strict "$work/archive/Harness Device.app"
    check "the archive's update signature" update_signed "$archive"
    check "the update signature is for $version" signed_version "$archive"
    check "the dmg holds the app at $version, universal, and Applications" dmg_app
    if [[ -n "$vendor_checks" ]]; then
      check "the archive's app is notarized" notarized_app "$work/archive/Harness Device.app"
      check "the dmg's app is notarized" notarized_app "$work/dmg/Harness Device.app"
      check "the dmg is notarized" notarized_dmg
    fi
    ;;
  linux)
    shopt -s nullglob
    appimages=("$dir"/Harness-Device-linux-*.AppImage)
    check "an AppImage" test ${#appimages[@]} -gt 0
    for appimage in "${appimages[@]}"; do
      name="$(basename "$appimage")"
      # The arch it names, whatever this host's: 62 is EM_X86_64, 183 EM_AARCH64.
      case "$name" in
        Harness-Device-linux-x64.AppImage) arch=x86_64 machine=3e00 ;;
        Harness-Device-linux-arm64.AppImage) arch=aarch64 machine=b700 ;;
        *) check "$name names an arch we build" false ;;
      esac
      check "$name and its update signature" with_signature "$appimage"
      check "$name is $arch" elf_machine "$appimage" "$machine"
      check "$name's runtime is static: it needs no libfuse2" static_runtime "$appimage"
      check "$name's update signature" update_signed "$appimage"
      check "$name's update signature is for $version" signed_version "$appimage"
    done
    ;;
  windows)
    shopt -s nullglob dotglob
    installers=("$dir"/Harness-Device-windows-*-setup.exe)
    check "an installer" test ${#installers[@]} -gt 0
    for installer in "${installers[@]}"; do
      name="$(basename "$installer")"
      check "$name's update signature" update_signed "$installer"
      check "$name's update signature is for $version" signed_version "$installer"
      if [[ -n "$vendor_checks" ]]; then
        check "$name's Authenticode signature" authenticode_valid "$installer"
        # NSIS packs the exe Authenticode signed before it, which --no-binary-patching keeps whole: Smart App Control
        # blocks it otherwise.
        folder="$work/${name%.exe}"
        app="$folder/harness-device.exe"
        check "$name packs harness-device.exe" packed "$installer" "$folder" harness-device.exe
        check "the harness-device.exe in $name keeps its Authenticode signature" authenticode_valid "$app"
        check "the harness-device.exe in $name is $version" app_version "$app"
        # The gate for the uninstaller: makensis ignores the exit code of the command that signs it, and Smart App
        # Control blocks an unsigned one (Code Integrity 3033/3089), so uninstall fails. The plugin DLLs, the
        # installer's and the uninstaller's, are signed alike so a reputation change cannot block them.
        uninstaller="$folder/uninstall.exe"
        # 7-Zip names an uninstaller that was never finalized (signed) uninstall.exe.nsis: such an installer fails here.
        check "$name packs uninstall.exe" packed "$installer" "$folder" uninstall.exe
        check "the uninstall.exe in $name is Authenticode-signed" authenticode_valid "$uninstaller"
        check "$name carries plugin DLLs" packed_dlls "$installer" "$folder/dlls"
        check "every DLL in $name is Authenticode-signed" dlls_signed "$folder/dlls"
        check "the uninstall.exe in $name carries plugin DLLs" packed_dlls "$uninstaller" "$folder/uninstall-dlls"
        check "every DLL in the uninstall.exe in $name is Authenticode-signed" dlls_signed "$folder/uninstall-dlls"
      fi
    done
    ;;
esac
