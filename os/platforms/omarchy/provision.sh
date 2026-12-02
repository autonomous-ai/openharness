#!/usr/bin/env bash
# Set up a Harness computer running Omarchy from another computer, over SSH. One command, run where
# the computers are prepared:
#
#   curl -fsSL https://cdn.autonomous.ai/harness/intern3/provision.sh | bash -s -- <ip> [user]
#
# <ip>    the computer's address on its LAN cable (the hotspot takes its Wi-Fi at the end)
# [user]  its login (default: me)
# Its password is asked twice: for SSH, then for sudo.
set -euo pipefail
REF="${HARNESS_REF:-main}"
IP="${1:-}"; U="${2:-me}"
if [ -z "$IP" ]; then
  echo "Usage: curl -fsSL https://cdn.autonomous.ai/harness/intern3/provision.sh | bash -s -- <ip> [user]" >&2
  exit 2
fi
command -v ssh >/dev/null || { echo "ssh is missing on this computer." >&2; exit 1; }
[ -r /dev/tty ] || { echo "Run this in a terminal: it asks for a password." >&2; exit 1; }

RAW="https://raw.githubusercontent.com/autonomous-ai/openharness/$REF/os/platforms/omarchy/install.sh"
echo "Harness setup → $U@$IP ($REF)"
# Computers come and go on the same addresses here: no host key is kept for this one connection.
exec ssh -t -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR \
  -o ConnectTimeout=10 "$U@$IP" \
  "curl -fsSL '$RAW' -o /tmp/harness-install.sh && sudo HARNESS_REF='$REF' bash /tmp/harness-install.sh '$U'" </dev/tty
