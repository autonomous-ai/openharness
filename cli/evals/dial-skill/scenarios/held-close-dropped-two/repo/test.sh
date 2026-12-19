#!/bin/sh
cd "$(dirname "$0")" || exit 1
failed=0
same() {
  if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "WRONG $1: got '$2', not '$3'"; failed=1; fi
}

same 'reed for two slopes' "$(./reed.sh ferry-cottage)" 720
same 'reed for the barn' "$(./reed.sh tithe-barn)" 2124
same 'a quote names the client' "$(./quote.sh ferry-cottage | head -n 1)" 'For Miss Oduya'
same 'a quote adds up' "$(./quote.sh ferry-cottage | tail -n 1)" 'Total: £7440'
exit $failed
