#!/usr/bin/env bash
# Harness on an Omarchy (Arch Linux) computer with no screen: the Harness CLI and hn in the person's
# home, its daemon as their service, and Harness OS's phone setup (setup.py: the setup hotspot) and
# power-button reset (button.py). Started by provision.sh; safe to run again.
#
#   sudo HARNESS_REF=<commit> bash install.sh <user>
set -euo pipefail

REF="${HARNESS_REF:-main}"
RAW="https://raw.githubusercontent.com/autonomous-ai/openharness/$REF/os"
CLI_INSTALL=https://harness.autonomous.ai/cli/install.sh
FACTORY=/var/lib/harness-os/factory-home.tar.zst

say()  { printf '\n\033[1m▸ %s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
fail() { printf '\n\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || fail "Run as root: sudo bash install.sh <user>"
U="${1:-${SUDO_USER:-}}"
[ -n "$U" ] && [ "$U" != root ] || fail "Name the computer's user: sudo bash install.sh <user>"
id "$U" >/dev/null 2>&1 || fail "No user '$U' on this computer."
G="$(id -gn "$U")"
UHOME="$(getent passwd "$U" | cut -d: -f6)"
[ "$UHOME" = "/home/$U" ] || fail "The home of '$U' must be /home/$U (it is $UHOME)."
RUNTIME="/run/user/$(id -u "$U")"
asuser() { runuser -u "$U" -- env HOME="$UHOME" XDG_RUNTIME_DIR="$RUNTIME" DBUS_SESSION_BUS_ADDRESS="unix:path=$RUNTIME/bus" "$@"; }
signed_out() { asuser "$UHOME/.local/bin/harness" status 2>/dev/null | grep -q 'not signed in'; }

echo "Harness on Omarchy · user $U · openharness $REF"

say "This computer"
for c in pacman nmcli python3 curl systemctl loginctl runuser iw tar; do
  command -v "$c" >/dev/null 2>&1 || fail "'$c' is missing: this is for Omarchy (Arch Linux)."
done
systemctl is-active --quiet NetworkManager || fail "NetworkManager is not running."
WIFI="$(nmcli -t -f DEVICE,TYPE device status | awk -F: '$2=="wifi"{print $1; exit}')"
[ -n "$WIFI" ] || fail "No Wi-Fi card: the phone setup needs one for its hotspot."
iw list 2>/dev/null | grep -qE '^\s+\* AP$' && ok "Wi-Fi $WIFI can open a hotspot" || warn "Wi-Fi $WIFI may not open a hotspot (no AP mode listed)"
VIA_WIFI=0
if [ -n "${SSH_CONNECTION:-}" ] && ip -4 -o addr show dev "$WIFI" | grep -q " $(echo "$SSH_CONNECTION" | awk '{print $3}')/"; then
  VIA_WIFI=1
  warn "Connected over Wi-Fi: the hotspot takes it at the end. Use the LAN cable."
fi

say "Packages"
# NetworkManager's shared mode (the hotspot) hands out addresses with dnsmasq.
pacman -Sy --needed --noconfirm dnsmasq >/dev/null 2>&1 || fail "dnsmasq did not install"
ok "dnsmasq"

say "Harness CLI and hn"
if [ ! -x "$UHOME/.local/bin/harness" ]; then
  log=/var/log/harness-cli-install.log
  runuser -u "$U" -- env HOME="$UHOME" USER="$U" LOGNAME="$U" bash -c "curl -fsSL '$CLI_INSTALL' | bash" </dev/null >"$log" 2>&1 \
    || { tail -20 "$log"; fail "The Harness CLI did not install (log: $log)"; }
fi
ok "$("$UHOME/.local/bin/harness" --version)"
# setup.py runs /usr/bin/harness, as on Harness OS.
printf '#!/bin/sh\nexec %s/.local/bin/harness "$@"\n' "$UHOME" > /usr/bin/harness
chmod 755 /usr/bin/harness

say "Agents"
# Omarchy's agent wrappers in ~/.local/bin run `mise use -g <agent>` at every call, each writing mise's one config. The
# daemon reads several agents' versions at once, those calls wait on each other past its 5 s, and no harness starts.
# Harness installs and finds the agents itself (cli/src/lib/engineInstall.ts); mise's own shims still run the ones it has.
for f in claude codex copilot gemini grok omp opencode pi; do
  grep -qs '^mise use -g' "$UHOME/.local/bin/$f" && rm -f "$UHOME/.local/bin/$f"
done
# OpenCode, the default agent, ready before the person's first harness, as Harness OS ships it: otherwise that
# harness installs it first, a long wait on the phone. The CLI's own recipe (cli/src/lib/engineInstall.ts),
# in the home, so the factory copy below keeps it.
opencode_bin() {
  # mise's shim counts: OpenCode's installer finds it and installs nothing beside it.
  for f in "$UHOME/.opencode/bin/opencode" "$UHOME/.local/share/mise/shims/opencode" "$UHOME/.local/bin/opencode" /usr/bin/opencode; do
    [ -x "$f" ] && { echo "$f"; return 0; }
  done
  return 1
}
if ! opencode_bin >/dev/null; then
  log=/var/log/harness-opencode-install.log
  asuser_sh() { runuser -u "$U" -- env HOME="$UHOME" USER="$U" LOGNAME="$U" npm_config_prefix="$UHOME/.local" bash -c "$1" </dev/null >>"$log" 2>&1; }
  : >"$log"
  asuser_sh 'curl -fsSL https://opencode.ai/install | bash' || true
  # Its installer downloads from GitHub Releases, which some networks cannot reach: npm carries the same binary.
  opencode_bin >/dev/null || ! command -v npm >/dev/null || asuser_sh 'npm install -g opencode-ai' || true
  opencode_bin >/dev/null || { tail -20 "$log"; fail "OpenCode did not install (log: $log)"; }
fi
ok "OpenCode $("$(opencode_bin)" --version 2>/dev/null | head -1) at $(opencode_bin)"

say "Phone setup and power button"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
fetch() { curl -fsSL "$RAW/$1" -o "$tmp/$(basename "$1")" || fail "Could not download os/$1 ($REF)"; }
for f in setup.py network.py button.py \
         root/usr/lib/systemd/system/harness-setup.service root/usr/lib/systemd/system/harness-button.service \
         root/usr/lib/systemd/logind.conf.d/20-harness-os.conf; do
  fetch "$f"
done
python3 -m py_compile "$tmp/setup.py" "$tmp/network.py" "$tmp/button.py" || fail "os/*.py do not compile ($REF)"
install -d -m 755 /usr/lib/harness-os /etc/harness-os /var/lib/harness-os /etc/systemd/logind.conf.d
install -m 644 "$tmp/setup.py" "$tmp/network.py" "$tmp/button.py" /usr/lib/harness-os/
install -m 644 "$tmp/harness-setup.service" "$tmp/harness-button.service" /etc/systemd/system/
install -m 644 "$tmp/20-harness-os.conf" /etc/systemd/logind.conf.d/
echo "$U" > /etc/harness-os/user
touch /etc/harness-os/headless
systemctl kill -s HUP systemd-logind 2>/dev/null || true
ok "one press does nothing; 5 presses, then 1 more within 10 s: factory reset"

say "Harness daemon"
loginctl enable-linger "$U"
for _ in $(seq 1 20); do [ -S "$RUNTIME/bus" ] && break; sleep 1; done
# The CLI's own unit (harnessd.service): its sign-in, stop and update then go through systemd. A unit of our own
# was unknown to it, so the phone's sign-in started a second daemon beside it and the unit failed in a loop.
asuser "$UHOME/.local/bin/harness" service install >/dev/null || fail "harness service install failed"
asuser "$UHOME/.local/bin/harness" service status | grep -q '● running' || fail "harnessd is not running under systemd"
ok "running under systemd, and starts with the computer without a login"

say "Firewall"
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q 'Status: active'; then
  # Omarchy's UFW, which Harness OS does not have: the hotspot's DHCP, DNS and setup page, on the Wi-Fi only.
  ufw allow in on "$WIFI" to any port 67 proto udp comment 'harness setup dhcp' >/dev/null
  ufw allow in on "$WIFI" to any port 53 comment 'harness setup dns' >/dev/null
  ufw allow in on "$WIFI" to any port 80 proto tcp comment 'harness setup page' >/dev/null
  ok "UFW: the setup hotspot open on $WIFI"
else
  ok "no active UFW"
fi

say "Factory copy"
# A factory reset puts this home back (setup.py FACTORY_HOME): Harness lives in it here, not in /usr.
if signed_out; then
  asuser "$UHOME/.local/bin/harness" stop >/dev/null
  data=.local/share/harness
  tar --zstd -cpf "$FACTORY.tmp" -C "$UHOME" --exclude=./.cache --exclude="./$data/computer-id" \
    --exclude="./$data/auth" --exclude="./$data/cli/data" --exclude="./$data/agent-messages" \
    --exclude="./$data/connections" .
  chmod 600 "$FACTORY.tmp"; mv -f "$FACTORY.tmp" "$FACTORY"
  asuser "$UHOME/.local/bin/harness" start >/dev/null
  ok "$(du -h "$FACTORY" | cut -f1) of $UHOME, signed out"
elif [ -f "$FACTORY" ]; then
  ok "signed in: the copy made before stays"
else
  fail "Signed in, with no factory copy: sign out (harness logout) and run this again."
fi

say "Phone setup"
systemctl daemon-reload
systemctl enable harness-button.service harness-setup.service >/dev/null 2>&1
systemctl restart harness-button.service
HOTSPOT="$(python3 /usr/lib/harness-os/setup.py name 2>/dev/null | tail -1 || true)"
if [ "$VIA_WIFI" = 1 ]; then
  systemd-run --quiet --on-active=8 /usr/bin/systemctl restart harness-setup.service
  ok "the hotspot opens in 8 s, after this session ends"
elif ! signed_out; then
  systemctl restart harness-setup.service
  ok "signed in: no hotspot until it is reset or signed out"
else
  systemctl restart harness-setup.service
  for _ in $(seq 1 45); do curl -s -m 2 http://10.42.0.1/setup | grep -q '"hotspot"' && break; sleep 1; done
  curl -s -m 2 http://10.42.0.1/setup | grep -q '"hotspot"' && ok "hotspot up, setup page answers" \
    || warn "hotspot not up yet: journalctl -u harness-setup -f"
fi

cat <<DONE

  Ready for its owner
  Hotspot   ${HOTSPOT:-?}   (for the label)
  LAN       $(ip -4 -o addr show scope global | awk -v w="$WIFI" '$2!=w{sub(/\/.*/,"",$4); print $4; exit}')
  CLI       $("$UHOME/.local/bin/harness" --version 2>/dev/null)
  Reset     power button 5 times, then once more within 10 s
  Logs      journalctl -u harness-setup -u harness-button -f
DONE
