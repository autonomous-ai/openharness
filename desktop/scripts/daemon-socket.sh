# Sourced by Desktop's scripts: read a local Harness daemon over its Unix socket.
#
# Never over its loopback port: since audit H1 a TCP client with no local credential gets a cut-down status and a 401
# everywhere else, and a script never reads that credential (#4997). The socket's file mode is the credential.

# daemon_socket <cli dir> <data dir> <port>: prints the socket of the daemon on <port> with that data folder. It asks
# the cli checkout, as the path can sit in a hashed folder under HOME when the data folder is too long for a socket.
# The caller's HOME must be the daemon's. Imports localSocket.ts only: config/env.ts would migrate the home's state.
daemon_socket() {
  local cli="$1" data="$2" port="$3" socket
  socket="$(cd "$cli" && exec ./node_modules/.bin/tsx --eval '
import { unixSocketPath } from "./src/lib/localSocket.ts"
console.log(unixSocketPath(process.argv[1], Number(process.argv[2])) ?? "")
' "$data" "$port")" || return 1
  if [[ -z "$socket" ]]; then
    echo "daemon_socket: no socket can exist for $data on port $port" >&2
    return 1
  fi
  printf '%s\n' "$socket"
}

# daemon_get <socket> <path>: prints the daemon's answer to GET <path>. Returns 1 when it cannot be reached (not up
# yet), so a wait loop goes on waiting. A cut-down answer cannot come over the socket; if one does, waiting will not
# help, so it ends the script at once: call it in the script's own shell (redirect it to a file, never `$(…)` or a pipe).
daemon_get() {
  local socket="$1" path="$2" body
  body="$(curl --silent --fail --max-time 2 --unix-socket "$socket" "http://localhost$path")" || return 1
  if jq -e 'type == "object" and .credentialRequired == true' >/dev/null 2>&1 <<<"$body"; then
    echo "daemon_get: $socket gave a cut-down answer (credentialRequired)" >&2
    exit 70
  fi
  printf '%s\n' "$body"
}
