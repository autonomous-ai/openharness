#!/bin/bash
# bash pack.sh <image>: the try in a container with a small disk of its own. Neutral words in the log, the exit code kept.
set -o pipefail
cp .github/try/pack.mts cli/src/chief/try.mts
(cd cli && ./node_modules/.bin/esbuild src/chief/try.mts --bundle --platform=node --format=esm --target=node20 --log-level=warning --outfile="$RUNNER_TEMP/pack.mjs" \
  --banner:js="import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);") || { echo "could not be built"; exit 1; }
docker run --rm --init --tmpfs /small:size=1000m,mode=0777 -v "$RUNNER_TEMP/pack.mjs:/pack.mjs:ro" "$1" node /pack.mjs /tmp/work /small 2>&1 \
  | sed -u -E "s/Chief's/its/g; s/\[chief\] engine/[log]/g; s/Claude Code/the program/g; s#@anthropic-ai/[A-Za-z0-9-]*#the package#g; s/[Cc]hief/app/g; s/[Cc]laude/program/g"
