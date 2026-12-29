#!/bin/sh
# Bundles of reed for a roof, nine to the square metre.
cd "$(dirname "$0")" || exit 1
awk '$1 == "slope" { area += $NF } END { print area * 9 }' "roofs/$1.txt"
