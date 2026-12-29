#!/bin/bash
# mac.sh <leg>: one part of the switch rows, on a hosted Mac with stand-in servers and a made-up key.
set -euo pipefail
KIT=$(cd "$(dirname "$0")" && pwd); TREE=$(cd "$KIT/../../.." && pwd); RUN=/Users/Shared/rig; REAL=$HOME
[ -n "${GITHUB_ACTIONS:-}" ] || { echo 'only on a hosted Mac'; exit 64; }
mkdir "$RUN"; mkdir "$RUN"/{tmp,etmp,out,home,claude,codex}
cp -R "$(dirname "$(dirname "$(command -v node)")")" "$RUN/node"; export PATH="$RUN/node/bin:$PATH"
cp -R "$TREE/cli" "$RUN/cli"; cp "$KIT"/{c.e2e.ts,api.mjs,prep.py,ran.py,table.py,sum.py,more.py,rig.sb} "$RUN/"
python3 -I "$KIT/fixed-ports.py" "$RUN/cli"
(cd "$RUN/cli" && npm ci --ignore-scripts --no-audit --no-fund --loglevel=error && git init -q .)
npm install --ignore-scripts --no-audit --no-fund --no-package-lock --loglevel=error --prefix "$RUN/engines" "@anthropic-ai/claude-code-darwin-arm64@$CLAUDE_VERSION" "@openai/codex@$CODEX_VERSION-darwin-arm64"
CLAUDE=$RUN/engines/node_modules/@anthropic-ai/claude-code-darwin-arm64/claude
CODEX=$(find "$RUN/engines/node_modules/@openai/codex/vendor" -type f -name codex -perm -u+x | head -1)
cp "$KIT/images.mts" "$RUN/cli/images.mts"; (cd "$RUN/cli" && node --import tsx images.mts "$RUN/cli" "$RUN/process-images.json"); rm "$RUN/cli/images.mts"
sw_vers; uname -m; node --version; tmux -V; "$CLAUDE" --version; "$CODEX" --version

row() {
  local run=$1 engine=$2 cases=$3 n=$4 code=0
  echo "== $run $engine $cases x$n · $(date +%T)"
  (cd "$RUN" && env -i HOME="$RUN/home" CLAUDE_CONFIG_DIR="$RUN/claude" CODEX_HOME="$RUN/codex" TMPDIR="$RUN/tmp" USER=rig LOGNAME=rig SHELL=/bin/bash TERM=xterm-256color LANG=en_US.UTF-8 \
    RIG="$RUN" CLAUDE_BIN="$CLAUDE" CODEX_BIN="$CODEX" HARNESS_PROCESS_IMAGES_ARTIFACT="$RUN/process-images.json" RUN="$run" ENGINE="$engine" CASES="$cases" N="$n" \
    PATH="$RUN/node/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
    /usr/bin/sandbox-exec -D RUN="$RUN" -D REAL="$REAL" -f "$RUN/rig.sb" /bin/bash -c '
      mkdir "$RIG/out/$RUN"; node "$RIG/api.mjs" 8123 "$RIG/out/$RUN/api.jsonl" & api=$!
      cd "$RIG/cli" && cp "$RIG/c.e2e.ts" e2e/c.e2e.ts
      npx --no-install vitest run --config vitest.e2e.config.ts e2e/c.e2e.ts > "$RIG/out/$RUN/vitest" 2>&1; kill "$api"
      python3 -I "$RIG/ran.py" "$RIG/out/$RUN" "$CASES" "$N"') || code=1
  [ "$code" = 0 ] || { bad=1; tail -30 "$RUN/out/$run/vitest" || true; }
  return 0
}
bad=0
stops() { for ms in 400 1000 1600 2200; do row "k$1$ms" "$1" "msgstop$ms" 1; done; }
case $1 in
  claude) row t1 claude text 1; [ "$bad" = 0 ] && { row s1 claude tool,perm,ask,bg,bgtext,subfg,subbg,rest,draft,loop,clitext 1; stops claude; } ;;
  codex) row t2 codex text 1; [ "$bad" = 0 ] && { row s2 codex tool,perm,ask,bg,bgtext,silent,rest,draft,loop,clitext 1; stops codex; } ;;
  messages) row ms1 claude msgx0,msgx300,msgx1000,msgt300 2; [ "$bad" = 0 ] && { row ms2 claude msgthree,msgboth,msgafter,msgstart 1; row mx1 codex msgbefore,msgafter,msgstart 2; } ;;
  again-a|again-b|again-c) row a1 claude msgx1000 6; row a2 claude msgx0,msgt300,msgx300 2 ;;
  stops) for i in 1 2 3; do row "ka$i" claude msgstop1600 1; row "kb$i" claude msgstop1000 1; done ;;
  plain) row p1 claude text,tool,perm,ask,bg,rest,draft 1; [ "$bad" = 0 ] && row p2 codex text,tool,perm,ask,bg,rest,draft 1 ;;
esac || true
cd "$RUN" && python3 -I sum.py '' || bad=1
for run in out/m* out/k*; do [ -d "$run" ] && python3 -I table.py "$(basename "$run")" | tail -n +3; done || true
python3 -I more.py || true
[ "$bad" = 0 ] && echo 'ALL RAN' || { echo 'NOT ALL RAN'; exit 1; }
