#!/usr/bin/env bash
# From now on this machine learns how people decide and answers for them, also after each start of it. Once, after setup.sh, as root:
#
#     ./service.sh gpu-2
#
# The last line it prints goes behind the others in the backend's CHIEF_DECIDE_SERVERS. From the release that has it on, new people come here. Its key
# and what it learned are in servers/gpu-2, and the key leaves this machine nowhere. More cards in the machine: `systemctl restart chief-decide`.
# To undo it: systemctl disable --now chief-decide
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

name=${1:-}
[[ $name =~ ^[a-z0-9-]{1,32}$ ]] || { echo "service: what is this server called? ./service.sh gpu-2" >&2; exit 1; }
[ -x home/venv/bin/python ] || { echo "service: setup.sh comes first" >&2; exit 1; }
# It runs as root and has everybody's calls: whoever could change a file or a folder of it would be root, and read them. So nobody else comes into this folder,
# all in it is root's, and nobody else could put another in its place.
theirs=$(find "$PWD" ! -user root -print -quit) at=$PWD
while [ -z "$theirs" ] && [ "$at" != / ]; do
  at=$(dirname "$at")
  [ -z "$(find "$at" -maxdepth 0 \( ! -user root -o -perm /022 \))" ] || theirs=$at
done
[ -z "$theirs" ] || { echo "service: $theirs is not root's. Put all of this where only root writes, and run setup.sh as root" >&2; exit 1; }

umask 077
chmod 700 .
mkdir -p "servers/$name"
[ -s "servers/$name/decide.key" ] || openssl ecparam -name prime256v1 -genkey -noout -out "servers/$name/decide.key"

(umask 022 && cat > /etc/systemd/system/chief-decide.service) <<UNIT
[Unit]
Description=How each person decides, learned for them alone
Wants=network-online.target
After=network-online.target

[Service]
WorkingDirectory=$PWD
# What the libraries keep goes into this folder too, the kernels that Triton and CUDA compile among it: /root is read-only here, and the first night of
# a new server failed by it. They hold no words of anybody's.
Environment=HOME=$PWD/home
ExecStart=$PWD/home/venv/bin/python serve.py $name
Restart=always
RestartSec=10
# A night that takes all the memory ends alone, and nothing here writes anywhere but in this folder:
# strict leaves /root and /home open, which are ProtectHome's.
OOMPolicy=continue
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=$PWD
PrivateTmp=yes
NoNewPrivileges=yes

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable chief-decide
systemctl restart chief-decide
echo "$name=$(openssl ec -in "servers/$name/decide.key" -pubout -outform DER 2>/dev/null | base64 -w0)"
