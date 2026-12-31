#!/usr/bin/env bash
# Builds Chief on the round dial for the host: chief_sim.sh <out-dir> [<source>...]
# writes <out-dir>/chief_sim (chief_sim.c says how it is driven), and <out-dir>/chief/*.o: the Chief copy of the Pro's files, and of each further
# source, as the firmware has them. Needs cc and python3 with Pillow.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
chief="$here/../main/chief"
pro="$here/../../../harness-pro/firmware"
out="$1"
shift
mkdir -p "$out/chief"
# The bundled font, never the host's: letters are the same on every host.
python3 "$pro/scripts/gen_fonts.py" --font "$pro/fonts/LiberationSans-Regular.ttf" --out "$out/pro_fonts.c" >/dev/null
p="$pro/main"
flags=(-std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" -fno-sanitize-recover=all -ffunction-sections -fdata-sections
       -include "$chief/chief_build.h" -I"$chief" -I"$p/display" -I"$p")
for src in "$p"/pod/{pod_model,pod_nav,decisions,pod_apps,pod_time,pod_shared,needs,pod_draw,pod_pet,pod_key,pod_inflate,engine_logos}.c \
           "$p"/pod/home/{ph_chief,ph_decisions,ph_overview,ph_ink}.c "$p"/display/{terminal,pro_canvas}.c "$p/app/pod_glue.c" "$out/pro_fonts.c" "$chief"/*.c "$chief"/pod/*.c "$@"; do
    [[ $src == "$chief"/* ]] && strict=-fsanitize=float-divide-by-zero || strict=-g   # the dial's own: what comes of it is another place on the board's chip
    cc "${flags[@]}" "$strict" -c -o "$out/chief/$(basename "$src" .c).o" "$src"
done
# Its pets are today's dial's, built as they are there.
cc -std=c11 -Wall -Wextra -Werror -O1 -g -I"$here/../main" -c -o "$out/pets.o" "$here/../main/ui/habitat/pets.c"
# As the board's linker, this one drops what nothing asks for: test_chief_sim.py reads from it which fonts and logos the dial has.
[[ $(uname) == Darwin ]] && drop=-Wl,-dead_strip || drop=-Wl,--gc-sections
cc "${flags[@]}" "$drop" -o "$out/chief_sim" "$here/chief_sim.c" "$out"/chief/*.o "$out/pets.o" -lm
