#!/usr/bin/env bash
# The rules of a talk with both ends real, and a day by chance: this firmware (pro_sim) and the computer's cable code (cli/src/cable) on one
# wire (real_cable.ts). Not a part of run.sh, as it needs what pro_sim.sh needs and cli's packages too (npm ci in cli).
#     test/real_cable.sh [minutes] [seed] [a word of the flows to run]
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cli="$(cd "$here/../../../../cli" && pwd)"
[[ -x "$cli/node_modules/.bin/vitest" ]] || { echo "real_cable.sh: npm ci in cli first" >&2; exit 1; }
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
if [[ -z "${PRO_SIM:-}" ]]; then
    bash "$here/pro_sim.sh" "$here/.." "$out"
    export PRO_SIM="$out/pro_sim"
fi
export MINUTES="${1:-4}" SEED="${2:-1}"
cd "$cli"
node_modules/.bin/vitest run --reporter verbose --config "$here/real_cable.config.ts" ${3:+-t "$3"}
