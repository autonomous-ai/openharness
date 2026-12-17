#!/bin/bash
# Double-click in Finder (or run in Terminal): starts the speech test on 127.0.0.1:8787 and opens it in the browser.
# Test tool for #5617 only. Keys come from ~/.config/dial-stt/keys.env and stay in this process.
cd "$(dirname "$0")" || exit 1
NODE="$HOME/.local/node22/bin/node"
[ -x "$NODE" ] || NODE=node
if [ ! -d node_modules/@grpc/grpc-js ]; then
  echo "First run: installing the gRPC client into this folder only…"
  PATH="$(dirname "$NODE"):$PATH" npm install --no-audit --no-fund >/dev/null || { echo "npm install failed"; read -r; exit 1; }
fi
(sleep 1; open "http://127.0.0.1:8787") &
exec "$NODE" server.mjs
