#!/bin/sh
# Whether this system's own env prints a variable given to it after all the others, by the very command the CLI runs.
E=__HARNESS_ENV_END__; bad=0; f=/tmp/env-order.$$
look() { # $1: what stands before
  code=$2; last="$(tr '\0' '\036' <"$f" | tr '\n' '\037' | sed "s/$(printf '\036')\$//" | sed "s/.*$(printf '\036')//")"
  many="$(tr -dc '\0' <"$f" | wc -c | tr -d ' ')"; marks="$(tr '\0' '\n' <"$f" | grep -c "^$E=")"
  after="$(tr '\0' '\n' <"$f" | grep -c '^ZZ_LAST=here$')"
  if [ "$code" = 0 ] && [ "$last" = "$E=" ] && [ "$marks" = 1 ] && [ "$after" = 1 ]; then echo "ok    $1: last of $many"; else echo "BAD   $1: exit $code, last '$last', $marks marks, others there: $after"; bad=1; fi
}
echo "note  $( (. /etc/os-release && echo "$PRETTY_NAME") 2>/dev/null || sw_vers -productVersion) · $(env --version 2>&1 | head -1)"
export ZZ_LAST=here TWO="a
b"
env -0 -u $E $E= >"$f"; look "the mark is new" $?
export __HARNESS_ENV_END__=old AFTER=1; env -0 -u $E $E= >"$f"; look "the mark was there" $?
env -i A=1 __HARNESS_ENV_END__= ZZ_LAST=here B=2 C=3 PATH="$PATH" sh -c "env -0 -u $E $E=" >"$f"; look "the mark was there, empty, before others" $?
rm -f "$f"; exit $bad
