#!/bin/sh
# The quote for a roof: the reed at 7 pounds a bundle, and 2400 for the ridge.
cd "$(dirname "$0")" || exit 1
roof="roofs/$1.txt"
field() { sed -n "s/^$1  *//p" "$roof" 2>/dev/null; }

bundles=$(./reed.sh "$1" 2>/dev/null)
echo "For $(field client)"
echo "$(field place)"
echo
echo "Reed, ${bundles:-0} bundles: £$((${bundles:-0} * 7))"
echo "Ridge: £2400"
echo "Total: £$((${bundles:-0} * 7 + 2400))"
